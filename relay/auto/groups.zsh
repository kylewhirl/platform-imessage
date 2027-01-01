#!/bin/zsh
set -eu
umask 077
cd "$HOME/Library/Application Support/Trellis-iMessage"
job="gui/$(id -u)/com.trellis.imessage-relay.groups"
case "$1" in
  stop)
    touch auto/STOP
    print 'Automatic group actions paused.'
    ;;
  status)
    if [[ -e auto/STOP ]]; then print 'Stopped'; else print 'Enabled'; fi
    launchctl print "$job" | grep -E '^[[:space:]]*(state|pid) = ' | head -2
    bin/node source/relay/auto/control.mjs status
    ;;
  start)
    touch auto/STOP
    bin/node source/relay/auto/control.mjs start
    launchctl kickstart -k "$job"
    unlink auto/STOP
    print 'Watching future events in configured groups.'
    ;;
  contact)
    read -r 'address?Trellis contact (+countrycode or email, blank disables): '
    print -r -- "$address" | bin/node source/relay/auto/control.mjs contact
    print 'Contact setting saved. Run the start command to apply.'
    ;;
  *) print 'Usage: groups.zsh status | stop | start | contact'; exit 1;;
esac
