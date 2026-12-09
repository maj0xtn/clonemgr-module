#!/system/bin/sh
# Safety net for the work-profile overlay. This runs before modules are mounted:
# if the previous boot never finished while the overlay was present, remove it.
MODDIR=${0%/*}
D=${CLONEMGR_DATA:-/data/adb/clonemgr}
mkdir -p "$D" 2>/dev/null
if [ -e "$D/booting" ] && [ -e "$MODDIR/system/product/overlay/ClonemgrUserTypes.apk" ]; then
  rm -rf "$MODDIR/system"
  echo 1 > "$D/overlay_auto_off"
fi
echo 1 > "$D/booting"
