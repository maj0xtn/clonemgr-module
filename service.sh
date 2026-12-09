#!/system/bin/sh
MODDIR=${0%/*}
sh "$MODDIR/clonectl.sh" boot >/dev/null 2>&1 &
sh "$MODDIR/clonectl.sh" watch >/dev/null 2>&1 &
