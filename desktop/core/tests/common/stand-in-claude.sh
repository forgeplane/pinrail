#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.0.0 (stand-in)"; exit 0; fi
echo "stand-in agent starting"
# before the files a test waits for, so that nothing is typed without it
if [ -f listen ]; then printf '\033[?2004h'; fi
# each written whole, then renamed, so a test never reads half of one
printf '%s\n' "$@" > argv.part && mv argv.part argv
printf '%s' "$TERM_PROGRAM" > term_program.part && mv term_program.part term_program
printf '%s' "$PINRAIL_RUN_TOKEN" > token.part && mv token.part token
printf '%s' "$PINRAIL_DATA_DIR" > data_dir.part && mv data_dir.part data_dir
printf '%s' "$SSH_AUTH_SOCK" > ssh_agent.part && mv ssh_agent.part ssh_agent
printf '%s' "$PINRAIL_URL" > url.part && mv url.part url
printf '%s' "$PINRAIL_CLI" > cli.part && mv cli.part cli
command -v pinrail > on_path.part; mv on_path.part on_path
if [ -f exit ]; then exit "$(cat exit)"; fi
# with a file named listen, it writes each line it is sent to heard
if [ -f listen ]; then while IFS= read -r line; do printf '%s\n' "$line" >> heard; done; exit 0; fi
# with a file named records, it writes what a test puts in the file named
# record as an OSC 7501 record, and removes it, and writes each line it is
# sent to heard
if [ -f records ]; then
  exec 3<&0
  (while IFS= read -r line; do printf '%s\n' "$line" >> heard; done) <&3 &
  while :; do
    # still starting: nothing is typed until its output stops
    if [ -f drawing ]; then printf '\033[0m'; echo yes > drawn; fi
    if [ -f record ]; then printf '\033]7501;%s\033\\' "$(cat record)"; rm record; fi
    if [ -f notify ]; then printf '\033]777;notify;%s\033\\' "$(cat notify)"; rm notify; fi
    sleep 0.05
  done
fi
exec sleep 600
