#!/system/bin/sh
# Clone Manager core.
# Only Android users named Clone<N> are ever modified; user 0 is never touched.
# Errors are printed to stderr as  E:<code>:<detail>

MOD=${CLONEMGR_MOD:-$(cd "$(dirname "$0")" && pwd)}
DATA=${CLONEMGR_DATA:-/data/adb/clonemgr}
LOGDIR=${CLONEMGR_LOGDIR:-/sdcard/Download}
LOCK=${CLONEMGR_LOCK:-/dev/.clonemgr.lock}
BACKUP=${CLONEMGR_BACKUP:-/sdcard/CloneManager}
DROOT=${CLONEMGR_DATAROOT:-/data}
PROC=${CLONEMGR_PROC:-/proc}
TICK=${CLONEMGR_TICK:-60}
MAXCLONES=20
# tests point these at fake commands by absolute path (busybox runs its own applets before it looks at PATH)
CHOWN=${CLONEMGR_CHOWN:-chown}
CHCON=${CLONEMGR_CHCON:-chcon}
LSCMD=${CLONEMGR_LS:-ls}
HELPER=com.clonemgr.helper
MAIN=android.intent.action.MAIN
LAUNCHER=android.intent.category.LAUNCHER

die() { echo "E:$1:$2" >&2; exit 1; }
oneline() { printf '%s\n' "$1" | head -n 3 | { all=; while IFS= read -r l; do all="$all$l "; done; printf '%.300s' "$all"; }; }
num() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; }
# for the steps that carry on after a failure: sets ERRCODE and LASTERR
fail() { ERRCODE=$1; LASTERR=$2; return 1; }

# settings: one file per key in $DATA, "getset <key> <default>"
getset() {
  v=$(head -n 1 "$DATA/set_$1" 2>/dev/null)
  num "$v" || v=$2
  echo "$v"
}

pkg_ok() {
  case "$1" in
    android) return 0 ;;
    ''|[!A-Za-z]*|*[!A-Za-z0-9._]*|*.|*..*) return 1 ;;
    *.*) return 0 ;;
  esac
  return 1
}
check_pkg() { pkg_ok "$1" || die badpkg "$1"; }

# prints: id number type running paused
clones() {
  cmd user list -v </dev/null 2>/dev/null | while IFS= read -r line; do
    case "$line" in *"id="*", name=Clone"*", type="*", flags="*) ;; *) continue ;; esac
    id=${line#*id=}; id=${id%%,*}
    n=${line#*, name=Clone}; n=${n%%, type=*}
    t=${line#*, type=}; t=${t%%,*}
    flags=${line#*, flags=}
    { num "$id" && num "$n"; } || continue
    [ "$id" != 0 ] || continue
    case "$flags" in *DISABLED*|*"(partial)"*) continue ;; esac
    case "$t" in
      profile.MANAGED) t=profile ;;
      profile.CLONE) t=clone ;;
      full.SECONDARY) t=user ;;
      *) t=other ;;
    esac
    r=0; case "$flags" in *"(running)"*) r=1 ;; esac
    q=0; case "$flags" in *QUIET_MODE*) q=1 ;; esac
    echo "$id $n $t $r $q"
  done
}

# profiles that use up a quota but are not ours (any name except Clone<N>).
# prints: id type name   (type: managed, clone, private)
foreign() {
  cmd user list -v </dev/null 2>/dev/null | while IFS= read -r line; do
    case "$line" in *"id="*", name="*", type="*", flags="*) ;; *) continue ;; esac
    id=${line#*id=}; id=${id%%,*}
    nm=${line#*, name=}; nm=${nm%%, type=*}
    t=${line#*, type=}; t=${t%%,*}
    flags=${line#*, flags=}
    num "$id" || continue
    [ "$id" != 0 ] || continue
    case "$flags" in *"(partial)"*) continue ;; esac
    rest=${nm#Clone}
    if [ "$rest" != "$nm" ] && num "$rest"; then continue; fi
    case "$t" in
      profile.MANAGED) t=managed ;;
      profile.CLONE) t=clone ;;
      profile.PRIVATE) t=private ;;
      *) continue ;;
    esac
    echo "$id $t $nm"
  done
}

# sets CID CN CT CQ
require() {
  num "$1" || die notclone "$1"
  found=$(clones | grep "^$1 ")
  [ -n "$found" ] || die notclone "$1"
  # shellcheck disable=SC2086
  set -- $found
  CID=$1; CN=$2; CT=$3; CQ=$5
}

has_pkg() { pm list packages --user "$1" "$2" </dev/null 2>/dev/null | grep -qxF "package:$2"; }
require_app() { check_pkg "$2"; has_pkg "$1" "$2" || die missing "$2"; }

remember() {
  mkdir -p "$DATA"
  grep -qxF "$2" "$DATA/apps_$1" 2>/dev/null || echo "$2" >> "$DATA/apps_$1"
}
forget() {
  [ -f "$DATA/apps_$1" ] || return 0
  grep -vxF "$2" "$DATA/apps_$1" > "$DATA/apps_$1.tmp"
  mv -f "$DATA/apps_$1.tmp" "$DATA/apps_$1"
}

install_into() {
  res=$(pm install-existing --user "$1" "$2" </dev/null 2>&1)
  case "$res" in
    *"installed for user"*) remember "$1" "$2" ;;
    *) LASTERR=$(oneline "$res"); return 1 ;;
  esac
}

unlock() { rm -rf "$LOCK"; }
lock() {
  if ! mkdir "$LOCK" 2>/dev/null; then
    # if the lock cannot be created at all, carry on without it
    [ -d "$LOCK" ] || return 0
    owner=$(cat "$LOCK/pid" 2>/dev/null)
    if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then die busy "$owner"; fi
    rm -rf "$LOCK"
    mkdir "$LOCK" 2>/dev/null || die busy lock
  fi
  echo $$ > "$LOCK/pid"
  trap unlock EXIT
}

cmd_create() {
  type=$1
  case "$type" in profile|clone|user) ;; *) die type "$type" ;; esac
  shift
  [ $# -gt 0 ] || die badpkg "no app selected"
  for p in "$@"; do require_app 0 "$p"; done
  lock

  # the limit the user chose (Android's own limit is checked by pm below)
  taken=" "; count=0
  for used in $(clones | cut -d' ' -f2); do taken="$taken$used "; count=$((count + 1)); done
  soft=$(getset softlimit 6)
  [ "$count" -lt "$soft" ] || die softlimit "$count/$soft"
  n=1
  while :; do
    case "$taken" in *" $n "*) n=$((n + 1)) ;; *) break ;; esac
  done

  case "$type" in
    profile) out=$(pm create-user --profileOf 0 --managed "Clone$n" </dev/null 2>&1) ;;
    clone) out=$(pm create-user --profileOf 0 --user-type android.os.usertype.profile.CLONE "Clone$n" </dev/null 2>&1) ;;
    user) out=$(pm create-user "Clone$n" </dev/null 2>&1) ;;
  esac
  case "$out" in
    *"created user id "*) id=${out##*created user id }; id=${id%%[!0-9]*} ;;
    *"space on disk"*) die space "$(oneline "$out")" ;;
    *[Mm]aximum*|*"annot add more"*|*"limit is reached"*) die limit "$(oneline "$out")" ;;
    *) die create "$(oneline "$out")" ;;
  esac
  num "$id" || die create "$(oneline "$out")"

  rm -f "$DATA/note_$id" "$DATA/apps_$id" "$DATA/keep_$id" "$DATA/idle_$id" "$DATA/tidy_$id"
  started=$(am start-user -w "$id" </dev/null 2>&1)
  if [ "$type" != user ]; then
    settings --user "$id" put secure user_setup_complete 1 </dev/null >/dev/null 2>&1
  fi

  ok=0; failed=; LASTERR=
  for p in "$@"; do
    if install_into "$id" "$p"; then ok=$((ok + 1)); else failed="$failed $p"; fi
  done
  if [ "$ok" -eq 0 ]; then
    pm remove-user "$id" </dev/null >/dev/null 2>&1
    rm -f "$DATA/apps_$id"
    die install "$LASTERR"
  fi
  # Android puts every system app of the ROM into a new profile; hide their launcher icons
  if [ "$type" != user ] && [ "$(getset tidy 1)" = 1 ]; then
    tidy_apply "$id" >/dev/null 2>&1
  fi
  echo "OK $id $n"
  for p in $failed; do echo "FAIL $p"; done
  case "$started" in *Error*) echo "WARN start" ;; esac
}

cmd_add() {
  require "$1"; shift
  [ $# -gt 0 ] || die badpkg "no app selected"
  for p in "$@"; do require_app 0 "$p"; done
  ok=0; failed=; LASTERR=
  for p in "$@"; do
    if install_into "$CID" "$p"; then ok=$((ok + 1)); else failed="$failed $p"; fi
  done
  [ "$ok" -gt 0 ] || die install "$LASTERR"
  echo "OK $CID $CN"
  for p in $failed; do echo "FAIL $p"; done
}

# runs a command that must print $1 on success
expect() {
  want=$1; code=$2; shift 2
  res=$("$@" </dev/null 2>&1)
  case "$res" in *"$want"*) echo OK ;; *) die "$code" "$(oneline "$res")" ;; esac
}

launcher_of() {
  cmd package query-activities --components --user "$1" -a $MAIN -c $LAUNCHER "$2" </dev/null 2>/dev/null |
    grep / | head -n 1 | sed 's/ //g'
}

cmd_launch() {
  require "$1"; require_app "$CID" "$2"
  [ "$CQ" = 0 ] || die paused "$CID"
  am start-user -w "$CID" </dev/null >/dev/null 2>&1
  comp=$(launcher_of "$CID" "$2")
  case "$comp" in */*) ;; *) die noactivity "$2" ;; esac
  if [ "$CT" = user ]; then
    am switch-user "$CID" </dev/null >/dev/null 2>&1 || die launch "switch-user"
    sleep 3
  fi
  res=$(am start --user "$CID" -a $MAIN -c $LAUNCHER -n "$comp" </dev/null 2>&1)
  case "$res" in *Error*|*Exception*) die launch "$(oneline "$res")" ;; esac
  echo OK
}

helper_version() {
  v=$(pm list packages --show-versioncode --user 0 $HELPER </dev/null 2>/dev/null |
    grep "^package:$HELPER versionCode:" | head -n 1)
  echo "${v##*versionCode:}"
}

ensure_helper() {
  [ -f "$MOD/helper.apk" ] || die helper "helper.apk missing"
  want=$(cat "$MOD/helper.version")
  [ "$(helper_version)" = "$want" ] && return 0
  size=$(($(wc -c < "$MOD/helper.apk")))
  # streamed on purpose: system_server may not read files under /data/adb
  res=$(pm install -r --user 0 -S "$size" < "$MOD/helper.apk" 2>&1)
  case "$res" in *Success*) ;; *) die helper "$(oneline "$res")" ;; esac
}

cmd_pin() {
  require "$1"
  case "$CT" in profile|clone) ;; *) die pinuser "$CT" ;; esac
  require_app "$CID" "$2"
  [ "$CQ" = 0 ] || die paused "$CID"
  ensure_helper
  am start-user -w "$CID" </dev/null >/dev/null 2>&1
  res=$(am start --user 0 -n $HELPER/.PinActivity --ei user "$CID" --es pkg "$2" --ei num "$CN" </dev/null 2>&1)
  case "$res" in *Error*|*Exception*) die helper "$(oneline "$res")" ;; esac
  echo OK
}

# the apps of a clone that the user can see: third-party ones and the ones we added.
# prints "<package> <frozen 0|1>"
clone_pkgs() {
  third=$(pm list packages -3 --user "$1" </dev/null 2>/dev/null | sed 's/^package://')
  every=$(pm list packages --user "$1" </dev/null 2>/dev/null | sed 's/^package://')
  off=$(pm list packages -d --user "$1" </dev/null 2>/dev/null | sed 's/^package://')
  added=
  # shellcheck disable=SC2013
  for p in $(cat "$DATA/apps_$1" 2>/dev/null); do
    printf '%s\n' "$every" | grep -qxF "$p" && added="$added $p"
  done
  # shellcheck disable=SC2086
  for p in $(printf '%s\n' $third $added | sort -u); do
    [ "$p" = "$HELPER" ] && continue
    f=0; printf '%s\n' "$off" | grep -qxF "$p" && f=1
    echo "$p $f"
  done
}

cmd_state() {
  all=$(clones)
  for id in $(printf '%s\n' "$all" | cut -d' ' -f1); do
    line=$(printf '%s\n' "$all" | grep "^$id ")
    note=-
    [ -s "$DATA/note_$id" ] && note=$(head -c 200 "$DATA/note_$id")
    echo "U $line $note"
    [ -e "$DATA/keep_$id" ] && echo "K $id"
    [ -e "$DATA/tidy_$id" ] && echo "H $id $(grep -c . "$DATA/tidy_$id" 2>/dev/null)"
    clone_pkgs "$id" | while read -r p f; do echo "P $id $p $f"; done
  done
}

cmd_apps() {
  if [ "$1" = all ]; then
    list=$(cmd package query-activities --components --user 0 -a $MAIN -c $LAUNCHER </dev/null 2>/dev/null |
      grep / | sed 's/^ *//; s|/.*||')
    third=$(pm list packages -3 --user 0 </dev/null | sed 's/^package://')
    list=$(printf '%s\n%s\n' "$list" "$third")
  else
    list=$(pm list packages -3 --user 0 </dev/null | sed 's/^package://')
  fi
  printf '%s\n' "$list" | grep . | grep -vxF "$HELPER" | sort -u
}

# the limits Android really enforces for a user type: "<max-allowed> <max-allowed-per-parent>"
type_limits() {
  out=$(dumpsys user </dev/null 2>/dev/null | sed -n "/usertype\.$1: *\$/,/mMaxAllowedPerParent/p")
  cap=$(printf '%s\n' "$out" | sed -n 's/^ *mMaxAllowed: *//p' | head -n 1)
  per=$(printf '%s\n' "$out" | sed -n 's/^ *mMaxAllowedPerParent: *//p' | head -n 1)
  echo "$cap $per"
}

# the smaller of "<max-allowed> <max-allowed-per-parent>"; -1 (unlimited) or empty is ignored
effective_limit() {
  lim=
  for v in "$1" "$2"; do
    num "$v" || continue
    if [ -z "$lim" ] || [ "$v" -lt "$lim" ]; then lim=$v; fi
  done
  echo "$lim"
}

OVERLAY_APK=ClonemgrUserTypes.apk
OVERLAY_PKG=com.clonemgr.userlimits
OVERLAY_DIR="$MOD/system/product/overlay"

cmd_info() {
  echo "version=$(sed -n 's/^version=//p' "$MOD/module.prop" 2>/dev/null)"
  echo "android=$(getprop ro.build.version.release)"
  echo "device=$(getprop ro.product.device)"
  echo "buildtype=$(getprop ro.build.type)"
  echo "debuggable=$(getprop ro.debuggable)"
  users=$(cmd user list -v </dev/null 2>/dev/null)
  echo "managed_total=$(printf '%s\n' "$users" | grep -c 'type=profile.MANAGED')"
  echo "clone_total=$(printf '%s\n' "$users" | grep -c 'type=profile.CLONE')"
  echo "managed_limit=$(effective_limit $(type_limits profile.MANAGED))"
  echo "clone_limit=$(effective_limit $(type_limits profile.CLONE))"
  if [ -f "$OVERLAY_DIR/$OVERLAY_APK" ]; then echo "overlay_file=1"; else echo "overlay_file=0"; fi
  ov=$(cmd overlay list --user 0 android </dev/null 2>/dev/null | grep "$OVERLAY_PKG")
  case "$ov" in "[x]"*) echo "overlay_active=1" ;; "[ ]"*) echo "overlay_active=0" ;; *) echo "overlay_active=-" ;; esac
  if [ -e "$DATA/overlay_auto_off" ]; then echo "overlay_auto_off=1"; else echo "overlay_auto_off=0"; fi
  echo "helper=$(helper_version)"
  echo "maxclones=$MAXCLONES"
  echo "softlimit=$(getset softlimit 6)"
  echo "autostart=$(getset autostart 1)"
  echo "autostop=$(getset autostop 0)"
  echo "tidy=$(getset tidy 1)"
  echo "backup_dir=$BACKUP"
  herr=$(head -n 1 "$DROOT/user/0/$HELPER/files/last_error.txt" 2>/dev/null)
  [ -z "$herr" ] || echo "helper_error=$herr"
  foreign | while IFS= read -r l; do echo "foreign=$l"; done
}

cmd_set() {
  key=$1; val=$2
  { num "$val" && [ "${#val}" -le 4 ]; } || die badvalue "$val"
  case "$key" in
    softlimit) [ "$val" -ge 1 ] && [ "$val" -le "$MAXCLONES" ] || die badvalue "$val" ;;
    autostart) [ "$val" -le 1 ] || die badvalue "$val" ;;
    autostop) [ "$val" -le 1440 ] || die badvalue "$val" ;;
    tidy) [ "$val" -le 1 ] || die badvalue "$val" ;;
    *) die badkey "$key" ;;
  esac
  mkdir -p "$DATA" && printf '%s\n' "$val" > "$DATA/set_$key" || die action "cannot save the setting"
  echo OK
}

# keep=on: this clone is never stopped by the idle watcher
cmd_keep() {
  require "$1"
  case "$2" in
    on) mkdir -p "$DATA" && : > "$DATA/keep_$CID" || die action "cannot save the setting" ;;
    off) rm -f "$DATA/keep_$CID" ;;
    *) die action "keep on|off" ;;
  esac
  echo OK
}

# opt-in: a static overlay for Android's own user-type config raises the work-profile quota.
# It takes effect after a reboot. Removing the file (or the module) undoes it.
cmd_overlay() {
  case "$1" in
    on)
      [ -f "$MOD/overlay/$OVERLAY_APK" ] || die overlay "overlay file missing"
      mkdir -p "$OVERLAY_DIR" && cp -f "$MOD/overlay/$OVERLAY_APK" "$OVERLAY_DIR/$OVERLAY_APK" ||
        die overlay "cannot copy the overlay"
      chmod 755 "$MOD/system" "$MOD/system/product" "$OVERLAY_DIR" 2>/dev/null
      chmod 644 "$OVERLAY_DIR/$OVERLAY_APK" 2>/dev/null
      chcon -R u:object_r:system_file:s0 "$MOD/system" 2>/dev/null
      rm -f "$DATA/overlay_auto_off"
      echo OK ;;
    off)
      [ -n "$MOD" ] && rm -rf "$MOD/system"
      rm -f "$DATA/overlay_auto_off"
      echo OK ;;
    *) die action "overlay on|off" ;;
  esac
}

# ---------------------------------------------------------------- tidy
# Android installs every system app of the ROM into each new profile, so the launcher's work tab
# shows a second (third...) Browser, Calculator, Camera... Only the launcher icons of those system
# apps are hidden, in the clone only: the component that carries the icon is disabled for that
# user. Nothing is uninstalled and the apps keep answering intents. The components are listed in
# $DATA/tidy_<id> so that "untidy" can switch them on again.

# "<package> <component>" for the launcher icons of the system apps that the clone does not use itself
tidy_components() {
  sys=$(pm list packages -s --user "$1" </dev/null 2>/dev/null | sed 's/^package://')
  mine=$(cat "$DATA/apps_$1" 2>/dev/null)
  cmd package query-activities --components --user "$1" -a $MAIN -c $LAUNCHER </dev/null 2>/dev/null |
    grep / | sed 's/ //g' | while read -r comp; do
      case "$comp" in *[!A-Za-z0-9._/\$]*) continue ;; esac
      p=${comp%%/*}
      pkg_ok "$p" || continue
      [ "$p" != "$HELPER" ] || continue
      printf '%s\n' "$sys" | grep -qxF "$p" || continue
      printf '%s\n' "$mine" | grep -qxF "$p" && continue
      echo "$p $comp"
    done
}

# hides them; prints "<hidden> <failed>"
tidy_apply() {
  list=$(tidy_components "$1")
  mkdir -p "$DATA" 2>/dev/null
  : >> "$DATA/tidy_$1"
  printf '%s\n' "$list" | {
    hid=0; bad=0
    while read -r p comp; do
      [ -n "$comp" ] || continue
      res=$(pm disable --user "$1" "$comp" </dev/null 2>&1)
      case "$res" in
        *"new state: disabled"*) echo "$comp" >> "$DATA/tidy_$1"; hid=$((hid + 1)) ;;
        *) bad=$((bad + 1)) ;;
      esac
    done
    echo "$hid $bad"
  }
}

tidy_target() {   # only the profiles are cluttered, a separate user has its own launcher
  require "$1"
  case "$CT" in profile|clone) ;; *) die notprofile "$CT" ;; esac
}

# T <package>   for every system app whose icon would be hidden
cmd_tidy_list() {
  tidy_target "$1"
  tidy_components "$CID" | cut -d' ' -f1 | sort -u | while read -r p; do echo "T $p"; done
}

cmd_tidy() {
  tidy_target "$1"
  lock
  r=$(tidy_apply "$CID")
  echo "OK ${r:-0 0}"
}

# C <clone number> <hidden> <failed>   for every profile
cmd_tidy_all() {
  lock
  clones | while read -r id n t _; do
    case "$t" in profile|clone) ;; *) continue ;; esac
    r=$(tidy_apply "$id")
    echo "C $n ${r:-0 0}"
  done
  echo DONE
}

cmd_untidy() {
  tidy_target "$1"
  lock
  ok=0; bad=0
  : > "$DATA/tidy_$CID.left"
  if [ -f "$DATA/tidy_$CID" ]; then
    while read -r comp; do
      case "$comp" in */*) ;; *) continue ;; esac
      case "$comp" in *[!A-Za-z0-9._/\$]*) continue ;; esac
      res=$(pm enable --user "$CID" "$comp" </dev/null 2>&1)
      case "$res" in
        *"new state: enabled"*) ok=$((ok + 1)) ;;
        *) bad=$((bad + 1)); echo "$comp" >> "$DATA/tidy_$CID.left" ;;
      esac
    done < "$DATA/tidy_$CID"
  fi
  mv -f "$DATA/tidy_$CID.left" "$DATA/tidy_$CID"
  echo "OK $ok $bad"
}

# ---------------------------------------------------------------- memory

# "<pid> <android user id>" for every app process (uid 10000 and up inside its user).
# Read from /proc rather than ps: the ps of toybox and busybox take different options.
proc_users() {
  grep -H '^Uid:' "$PROC"/[0-9]*/status 2>/dev/null |
    sed -n 's|^.*/\([0-9][0-9]*\)/status:Uid:[[:space:]]*\([0-9][0-9]*\).*|\1 \2|p' |
    while read -r pid uid; do
      [ $((uid % 100000)) -ge 10000 ] && echo "$pid $((uid / 100000))"
    done
}

# "<pss kB> <processes>" for one Android user ($2 = the output of proc_users)
user_ram() {
  printf '%s\n' "$2" | grep -E "^[0-9]+ $1\$" | {
    t=0; n=0
    while read -r pid _; do
      p=$(sed -n 's/^Pss:[[:space:]]*\([0-9]*\).*/\1/p' "$PROC/$pid/smaps_rollup" 2>/dev/null | head -n 1)
      num "$p" || p=$(sed -n 's/^VmRSS:[[:space:]]*\([0-9]*\).*/\1/p' "$PROC/$pid/status" 2>/dev/null | head -n 1)
      num "$p" || continue
      t=$((t + p)); n=$((n + 1))
    done
    echo "$t $n"
  }
}

meminfo_kb() { sed -n "s/^$1:[[:space:]]*\([0-9]*\).*/\1/p" "$PROC/meminfo" 2>/dev/null | head -n 1; }

# R <user id> <pss kB> <processes>   (user 0 = the owner's own apps)
# M <total kB> <available kB> <swap used kB>
cmd_ram() {
  procs=$(proc_users)
  for id in 0 $(clones | cut -d' ' -f1); do
    r=$(user_ram "$id" "$procs")
    echo "R $id ${r:-0 0}"
  done
  tot=$(meminfo_kb MemTotal); av=$(meminfo_kb MemAvailable)
  st=$(meminfo_kb SwapTotal); sf=$(meminfo_kb SwapFree)
  su=0
  if num "$st" && num "$sf"; then su=$((st - sf)); fi
  echo "M ${tot:-0} ${av:-0} $su"
}

# a user is idle when every one of its processes has an oom_score_adj of 300 or more
# (foreground, visible, perceptible and foreground-service processes are all below that)
user_idle() {
  r=$(printf '%s\n' "$2" | grep -E "^[0-9]+ $1\$" | {
    busy=0
    while read -r pid _; do
      a=$(head -n 1 "$PROC/$pid/oom_score_adj" 2>/dev/null)
      case "$a" in ''|*[!0-9-]*) continue ;; esac
      [ "$a" -ge 300 ] || busy=1
    done
    echo $busy
  })
  [ "$r" = 0 ]
}

# one round of the idle watcher: stops running clones that have been idle for `autostop` minutes
watch_once() {
  mins=$(getset autostop 0)
  if [ "$mins" -eq 0 ]; then rm -f "$DATA"/idle_*; return 0; fi
  procs=$(proc_users)
  [ -n "$procs" ] || return 0     # no process list: never guess
  now=$(date +%s)
  clones | while read -r id n t r q; do
    case "$t" in profile|clone) ;; *) continue ;; esac
    if [ "$r" = 0 ] || [ -e "$DATA/keep_$id" ] || ! user_idle "$id" "$procs"; then
      rm -f "$DATA/idle_$id"; continue
    fi
    since=$(head -n 1 "$DATA/idle_$id" 2>/dev/null)
    if ! num "$since"; then printf '%s\n' "$now" > "$DATA/idle_$id"; continue; fi
    if [ $((now - since)) -ge $((mins * 60)) ]; then
      am stop-user -f "$id" </dev/null >/dev/null 2>&1
      rm -f "$DATA/idle_$id"
      printf '%s stopped Clone%s (idle %s min)\n' "$(date)" "$n" "$mins" >> "$DATA/watch.log"
    fi
  done
}

cmd_watch() {
  mkdir -p "$DATA"
  i=0
  until [ "$(getprop sys.boot_completed)" = 1 ]; do
    i=$((i + 1)); [ "$i" -lt 180 ] || exit 0; sleep 2
  done
  while :; do
    sleep "$TICK"
    watch_once
    # keep the log small
    sz=$(wc -c < "$DATA/watch.log" 2>/dev/null); sz=${sz##* }
    if num "$sz" && [ "$sz" -ge 20000 ]; then
      tail -n 50 "$DATA/watch.log" > "$DATA/watch.log.tmp" && mv -f "$DATA/watch.log.tmp" "$DATA/watch.log"
    fi
  done
}

# ------------------------------------------------- app data: backup, restore, copy
# Only the internal data of an app is handled ($DROOT/user/<id>/<pkg> and $DROOT/user_de/<id>/<pkg>);
# cache, code_cache and lib are skipped. A destination is always a Clone<N> user, never user 0.
# Data tied to the device's keystore cannot be moved and the app may ask for a new login.

valid_stamp() {
  case "$1" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]) return 0 ;;
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]-pre) return 0 ;;
  esac
  return 1
}

size_kb() {
  t=0
  for d in "$@"; do
    [ -d "$d" ] || continue
    s=$(du -sk "$d" 2>/dev/null | cut -f1)
    num "$s" && t=$((t + s))
  done
  echo "$t"
}

# $1 = existing directory, $2 = kB needed (plus a margin). Unknown free space counts as enough:
# tar reports a full disk by itself.
space_ok() {
  free=${CLONEMGR_FREE_KB:-$(df -Pk "$1" 2>/dev/null | tail -n 1 | { read -r _ _ _ a _; echo "$a"; })}
  num "$free" || return 0
  [ "$free" -ge $(($2 + $2 / 5 + 10240)) ]
}

ensure_unlocked() {
  [ "$1" != 0 ] || return 0     # user 0 is never started or stopped by this module
  am start-user -w "$1" </dev/null >/dev/null 2>&1
  am get-started-user-state "$1" </dev/null 2>/dev/null | grep -q RUNNING_UNLOCKED
}

app_uid() {
  u=$(pm list packages -U --user "$1" "$2" </dev/null 2>/dev/null | grep "^package:$2 " |
    sed -n 's/.*uid:\([0-9]*\).*/\1/p' | head -n 1)
  num "$u" || u=$(stat -c %u "$DROOT/user/$1/$2" 2>/dev/null)
  echo "$u"
}

# the SELinux label of a directory (with the categories of its app), or nothing
ctx_of() {
  c=$($LSCMD -Zd "$1" 2>/dev/null | head -n 1)
  for w in $c; do
    case "$w" in u:object_r:*) echo "$w"; return 0 ;; esac
  done
  return 0
}

# archives the top-level entries of $1 (except cache, code_cache, lib) into $2
# returns 2 when there is nothing to archive; the tar message is left in TARERR
data_pack() {
  src=$1; out=$2
  set --
  for f in "$src"/* "$src"/.[!.]* "$src"/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    case "${f##*/}" in cache|code_cache|lib) continue ;; esac
    set -- "$@" "${f##*/}"
  done
  [ $# -gt 0 ] || return 2
  TARERR=$(tar -C "$src" -cf "$out" "$@" </dev/null 2>&1)
}

# removes what data_pack would have archived
data_wipe() {
  for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    case "${f##*/}" in cache|code_cache|lib) continue ;; esac
    rm -rf "$f"
  done
}

# gives the restored entries to the app of the destination user and puts its SELinux label on them
data_fix() {
  for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    case "${f##*/}" in cache|code_cache|lib) continue ;; esac
    $CHOWN -hR "$2:$2" "$f" 2>/dev/null || return 1
    [ -z "$3" ] || $CHCON -hR "$3" "$f" 2>/dev/null || return 1
  done
  return 0
}

# $1 user id, $2 clone number, $3 package, $4 "" or "-pre". Sets BSTAMP.
backup_one() {
  b_id=$1; b_n=$2; b_pkg=$3
  [ -n "$BACKUP" ] || { fail action "no backup folder"; return 1; }
  ensure_unlocked "$b_id" || { fail paused "$b_id"; return 1; }
  [ -d "$DROOT/user/$b_id/$b_pkg" ] || [ -d "$DROOT/user_de/$b_id/$b_pkg" ] || { fail nodata "$b_pkg"; return 1; }
  am force-stop --user "$b_id" "$b_pkg" </dev/null >/dev/null 2>&1
  base="$BACKUP/Clone$b_n/$b_pkg"
  mkdir -p "$base" 2>/dev/null || { fail space "cannot create $base"; return 1; }
  need=$(size_kb "$DROOT/user/$b_id/$b_pkg" "$DROOT/user_de/$b_id/$b_pkg")
  space_ok "$base" "$need" || { fail space "$need kB needed"; return 1; }
  BSTAMP=$(date +%Y%m%d-%H%M%S)$4
  while [ -e "$base/$BSTAMP" ]; do    # a second backup within the same second
    sleep 1
    BSTAMP=$(date +%Y%m%d-%H%M%S)$4
  done
  dest="$base/$BSTAMP"
  mkdir "$dest" 2>/dev/null || { fail backup "$BSTAMP exists"; return 1; }
  made=0
  for kind in user user_de; do
    src="$DROOT/$kind/$b_id/$b_pkg"
    [ -d "$src" ] || continue
    data_pack "$src" "$dest/$kind.tar"; rc=$?
    case $rc in
      0) made=$((made + 1)) ;;
      2) rm -f "$dest/$kind.tar" ;;
      *) rm -rf "$dest"; fail backup "$(oneline "$TARERR")"; return 1 ;;
    esac
  done
  if [ "$made" -eq 0 ]; then rm -rf "$dest"; fail nodata "$b_pkg"; return 1; fi
  printf 'package=%s\nclone=%s\ndate=%s\n' "$b_pkg" "$b_n" "$(date)" > "$dest/meta" 2>/dev/null
  # only the 3 newest safety copies are kept
  if [ "$4" = -pre ]; then
    list=$(for pre in "$base"/*-pre; do [ -d "$pre" ] && echo "${pre##*/}"; done | sort -r | tail -n +4)
    for old in $list; do valid_stamp "$old" && rm -rf "$base/$old"; done
  fi
  return 0
}

# puts the archives found in $4 into the app $3 of the clone $1 (number $2).
# The current data is saved first as a "-pre" backup.
restore_from() {
  r_id=$1; r_n=$2; r_pkg=$3; r_from=$4
  [ "$r_id" != 0 ] || { fail action "never user 0"; return 1; }
  if ! has_pkg "$r_id" "$r_pkg"; then
    install_into "$r_id" "$r_pkg" || { fail missing "$r_pkg"; return 1; }
  fi
  ensure_unlocked "$r_id" || { fail paused "$r_id"; return 1; }
  uid=$(app_uid "$r_id" "$r_pkg")
  { num "$uid" && [ $((uid / 100000)) = "$r_id" ]; } || { fail restore "wrong uid '$uid'"; return 1; }
  for kind in user user_de; do
    [ -f "$r_from/$kind.tar" ] || continue
    tar -tf "$r_from/$kind.tar" </dev/null >/dev/null 2>&1 || { fail restore "damaged archive"; return 1; }
    [ -d "$DROOT/$kind/$r_id/$r_pkg" ] || { fail restore "no $kind folder; open the app once first"; return 1; }
  done
  am force-stop --user "$r_id" "$r_pkg" </dev/null >/dev/null 2>&1
  backup_one "$r_id" "$r_n" "$r_pkg" -pre || [ "$ERRCODE" = nodata ] || return 1
  for kind in user user_de; do
    [ -f "$r_from/$kind.tar" ] || continue
    dst="$DROOT/$kind/$r_id/$r_pkg"
    ctx=$(ctx_of "$dst")
    data_wipe "$dst"
    res=$(tar -C "$dst" -xf "$r_from/$kind.tar" </dev/null 2>&1) || { fail restore "$(oneline "$res")"; return 1; }
    data_fix "$dst" "$uid" "$ctx" || { fail restore "cannot set owner or SELinux label"; return 1; }
  done
  am force-stop --user "$r_id" "$r_pkg" </dev/null >/dev/null 2>&1
  return 0
}

restore_one() {
  valid_stamp "$4" || { fail badstamp "$4"; return 1; }
  pkg_ok "$3" || { fail badpkg "$3"; return 1; }
  dir="$BACKUP/Clone$2/$3/$4"
  [ -f "$dir/user.tar" ] || [ -f "$dir/user_de.tar" ] || { fail nobackup "$4"; return 1; }
  restore_from "$1" "$2" "$3" "$dir"
}

cmd_backup() {
  require "$1"; require_app "$CID" "$2"
  lock
  backup_one "$CID" "$CN" "$2" "" || die "$ERRCODE" "$LASTERR"
  echo "OK $BSTAMP"
}

cmd_backup_all() {
  require "$1"
  lock
  ok=0; bad=0; skipped=0
  for p in $(clone_pkgs "$CID" | cut -d' ' -f1); do
    if backup_one "$CID" "$CN" "$p" ""; then
      echo "OK $p $BSTAMP"; ok=$((ok + 1))
    elif [ "$ERRCODE" = nodata ]; then
      echo "SKIP $p"; skipped=$((skipped + 1))
    else
      echo "FAIL $p $ERRCODE"; bad=$((bad + 1))
    fi
  done
  echo "DONE $ok $bad $skipped"
}

cmd_restore() {
  require "$1"; check_pkg "$2"
  lock
  restore_one "$CID" "$CN" "$2" "$3" || die "$ERRCODE" "$LASTERR"
  echo OK
}

cmd_restore_all() {
  require "$1"
  lock
  ok=0; bad=0
  for d in "$BACKUP/Clone$CN"/*; do
    [ -d "$d" ] || continue
    p=${d##*/}
    pkg_ok "$p" || continue
    latest=$(for s in "$d"/*; do
      [ -d "$s" ] || continue
      b=${s##*/}; valid_stamp "$b" || continue
      case "$b" in *-pre) continue ;; esac
      echo "$b"
    done | sort | tail -n 1)
    [ -n "$latest" ] || continue
    if restore_one "$CID" "$CN" "$p" "$latest"; then
      echo "OK $p $latest"; ok=$((ok + 1))
    else
      echo "FAIL $p $ERRCODE"; bad=$((bad + 1))
    fi
  done
  [ $((ok + bad)) -gt 0 ] || die nobackup "Clone$CN"
  echo "DONE $ok $bad"
}

# B <clone number> <package> <stamp> <size kB>
cmd_backups() {
  for d in "$BACKUP"/Clone*/*/*; do
    [ -d "$d" ] || continue
    stamp=${d##*/}; rest=${d%/*}; p=${rest##*/}; cl=${rest%/*}; cl=${cl##*/}; n=${cl#Clone}
    num "$n" || continue
    valid_stamp "$stamp" || continue
    [ -f "$d/user.tar" ] || [ -f "$d/user_de.tar" ] || continue
    echo "B $n $p $stamp $(size_kb "$d")"
  done
}

cmd_backup_delete() {
  [ -n "$BACKUP" ] || die action "no backup folder"
  num "$1" || die badpkg "$1"
  check_pkg "$2"
  valid_stamp "$3" || die badstamp "$3"
  d="$BACKUP/Clone$1/$2/$3"
  [ -d "$d" ] || die nobackup "$3"
  rm -rf "$d"
  rmdir "$BACKUP/Clone$1/$2" 2>/dev/null
  echo OK
}

# copydata <source: 0 or a clone id> <destination clone id> <package>
# The source is only read (its app is stopped for a moment); the destination must be a Clone<N>.
cmd_copydata() {
  if [ "$1" = 0 ]; then
    s_id=0
  else
    require "$1"; s_id=$CID
  fi
  require "$2"
  [ "$s_id" != "$CID" ] || die action "source and destination are the same"
  check_pkg "$3"
  has_pkg "$s_id" "$3" || die missing "$3"
  lock
  ensure_unlocked "$s_id" || die paused "$s_id"
  tmp="$DATA/copy.$$"
  rm -rf "$tmp"; mkdir -p "$tmp" 2>/dev/null || die space "cannot create a temporary folder"
  am force-stop --user "$s_id" "$3" </dev/null >/dev/null 2>&1
  need=$(size_kb "$DROOT/user/$s_id/$3" "$DROOT/user_de/$s_id/$3")
  space_ok "$tmp" "$need" || { rm -rf "$tmp"; die space "$need kB needed"; }
  made=0
  for kind in user user_de; do
    [ -d "$DROOT/$kind/$s_id/$3" ] || continue
    data_pack "$DROOT/$kind/$s_id/$3" "$tmp/$kind.tar"; rc=$?
    case $rc in
      0) made=$((made + 1)) ;;
      2) rm -f "$tmp/$kind.tar" ;;
      *) rm -rf "$tmp"; die backup "$(oneline "$TARERR")" ;;
    esac
  done
  [ "$made" -gt 0 ] || { rm -rf "$tmp"; die nodata "$3"; }
  restore_from "$CID" "$CN" "$3" "$tmp"; rc=$?
  rm -rf "$tmp"
  [ "$rc" -eq 0 ] || die "$ERRCODE" "$LASTERR"
  echo OK
}

cmd_note() {
  require "$1"
  if [ "$2" = - ]; then rm -f "$DATA/note_$CID"; echo OK; return; fi
  case "$2" in ''|*[!A-Za-z0-9+/=]*) die note "invalid" ;; esac
  [ "${#2}" -le 200 ] || die note "too long"
  mkdir -p "$DATA"
  printf '%s' "$2" > "$DATA/note_$CID"
  echo OK
}

# Everything is captured into variables first: `cmd` hands its stdout to
# system_server, which fails when that is a file on /sdcard (FAILED_TRANSACTION).
cmd_log() {
  mkdir -p "$LOGDIR" 2>/dev/null
  logfile="$LOGDIR/clonemgr-log.txt"
  t_info=$(cmd_info 2>&1)
  t_users=$(cmd user list -v </dev/null 2>&1)
  t_state=$(cmd_state 2>&1)
  t_max=$(getprop fw.max_users)
  t_ov=$(cmd overlay list --user 0 android </dev/null 2>&1 | head -n 40)
  t_log=$(logcat -d -t 1500 </dev/null 2>/dev/null |
    grep -iE 'UserManager|UserController|clonemgr|ShortcutService|LauncherApps' | tail -n 200)
  t_ram=$(cmd_ram 2>&1)
  t_herr=$(head -n 40 "$DROOT/user/0/$HELPER/files/last_error.txt" 2>/dev/null)
  t_watch=$(tail -n 20 "$DATA/watch.log" 2>/dev/null)
  printf '== info\n%s\n== fw.max_users=%s\n== users\n%s\n== state\n%s\n== overlays\n%s\n== ram\n%s\n== helper last error\n%s\n== idle watcher\n%s\n== logcat\n%s\n' \
    "$t_info" "$t_max" "$t_users" "$t_state" "$t_ov" "$t_ram" "$t_herr" "$t_watch" "$t_log" > "$logfile" 2>/dev/null ||
    die action "cannot write $logfile"
  [ -s "$logfile" ] || die action "cannot write $logfile"
  echo "$logfile"
}

# after boot Android only auto-starts a few profiles; start the rest
cmd_boot() {
  i=0
  until [ "$(getprop sys.boot_completed)" = 1 ]; do
    i=$((i + 1)); [ "$i" -lt 180 ] || exit 0; sleep 2
  done
  rm -f "$DATA/booting"
  [ "$(getset autostart 1)" = 1 ] || exit 0
  i=0
  until am get-started-user-state 0 </dev/null 2>/dev/null | grep -q RUNNING_UNLOCKED; do
    i=$((i + 1)); [ "$i" -lt 720 ] || exit 0; sleep 5
  done
  sleep 10
  clones | while read -r id _ t r q; do
    case "$t" in profile|clone) ;; *) continue ;; esac
    [ "$r" = 0 ] && [ "$q" = 0 ] && am start-user "$id" </dev/null >/dev/null 2>&1
  done
}

c=$1
[ $# -gt 0 ] && shift
case "$c" in
  info) cmd_info ;;
  state) cmd_state ;;
  apps) cmd_apps "$1" ;;
  create) cmd_create "$@" ;;
  add) cmd_add "$@" ;;
  uninstall) require "$1"; require_app "$CID" "$2"; expect Success action pm uninstall --user "$CID" "$2"; forget "$CID" "$2" ;;
  clear) require "$1"; require_app "$CID" "$2"; expect Success action pm clear --user "$CID" "$2" ;;
  forcestop) require "$1"; require_app "$CID" "$2"; am force-stop --user "$CID" "$2" </dev/null || die action force-stop; echo OK ;;
  freeze) require "$1"; require_app "$CID" "$2"; expect "new state: disabled" action pm disable-user --user "$CID" "$2" ;;
  unfreeze) require "$1"; require_app "$CID" "$2"; expect "new state: enabled" action pm enable --user "$CID" "$2" ;;
  launch) cmd_launch "$1" "$2" ;;
  pin) cmd_pin "$1" "$2" ;;
  start) require "$1"; [ "$CQ" = 0 ] || die paused "$CID"; expect Success action am start-user -w "$CID" ;;
  stop) require "$1"; am stop-user -f "$CID" </dev/null >/dev/null 2>&1 || die action stop-user; echo OK ;;
  switch) require "$1"; [ "$CT" = user ] || die action "not a switchable user"
    am start-user -w "$CID" </dev/null >/dev/null 2>&1; am switch-user "$CID" </dev/null || die action switch-user; echo OK ;;
  delete) require "$1"; expect Success action pm remove-user "$CID"; rm -f "$DATA/note_$CID" "$DATA/apps_$CID" "$DATA/keep_$CID" "$DATA/idle_$CID" "$DATA/tidy_$CID" ;;
  note) cmd_note "$1" "$2" ;;
  overlay) cmd_overlay "$1" ;;
  set) cmd_set "$1" "$2" ;;
  keep) cmd_keep "$1" "$2" ;;
  ram) cmd_ram ;;
  backup) cmd_backup "$1" "$2" ;;
  backup-all) cmd_backup_all "$1" ;;
  backups) cmd_backups ;;
  restore) cmd_restore "$1" "$2" "$3" ;;
  restore-all) cmd_restore_all "$1" ;;
  backup-delete) cmd_backup_delete "$1" "$2" "$3" ;;
  copydata) cmd_copydata "$1" "$2" "$3" ;;
  watch) cmd_watch ;;
  watch-once) watch_once ;;
  tidy) cmd_tidy "$1" ;;
  tidy-list) cmd_tidy_list "$1" ;;
  tidy-all) cmd_tidy_all ;;
  untidy) cmd_untidy "$1" ;;
  accent)
    shade=system_accent1_600; [ "$1" = dark ] && shade=system_accent1_200
    cmd overlay lookup --user 0 android "android:color/$shade" </dev/null ;;
  log) cmd_log ;;
  reboot) svc power reboot ;;
  boot) cmd_boot ;;
  *) die action "unknown command" ;;
esac
