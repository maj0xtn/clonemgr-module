#!/system/bin/sh
# Removes the helper app and notes. Clones and their data are NOT deleted.
(
  i=0
  until [ "$(getprop sys.boot_completed)" = "1" ] || [ "$i" -ge 150 ]; do
    sleep 2
    i=$((i + 1))
  done
  sleep 10
  pm uninstall com.clonemgr.helper
  rm -rf /data/adb/clonemgr
) >/dev/null 2>&1 &
