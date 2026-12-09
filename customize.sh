# shellcheck shell=sh disable=SC2154
ui_print "- Clone Manager 3.2.2"
[ "$API" -ge 31 ] || abort "! Android 12 or newer is required"

# an update keeps the work-profile overlay switched on if it was on
OLD=/data/adb/modules/clonemgr
OV=system/product/overlay/ClonemgrUserTypes.apk
if [ -f "$OLD/$OV" ]; then
  mkdir -p "$MODPATH/system/product/overlay"
  cp -f "$MODPATH/overlay/ClonemgrUserTypes.apk" "$MODPATH/$OV"
  set_perm_recursive "$MODPATH/system" 0 0 0755 0644
  ui_print "- Work-profile overlay stays ON"
fi
set_perm "$MODPATH/clonectl.sh" 0 0 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/post-fs-data.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755
ui_print "- Reboot, then open the module WebUI"
