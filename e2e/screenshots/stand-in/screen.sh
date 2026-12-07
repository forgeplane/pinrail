# Shared by the stand-in agents. A stand-in defines `body`, which prints
# the agent's conversation from the top of the terminal, and `footer`,
# which prints its input box in the last FOOT rows, with the cursor in
# the box at PROMPT_ROW and PROMPT_COL of it. This draws both, again
# whenever the terminal is resized, tells the terminal that the agent
# works (OSC 7501), and then waits, so that its session shows Working.

esc=$(printf '\033')
dim="${esc}[2m"; bold="${esc}[1m"; off="${esc}[0m"
fg() { printf '%s[38;5;%sm' "$esc" "$1"; }
rgb() { printf '%s[38;2;%s;%s;%sm' "$esc" "$1" "$2" "$3"; }

# rule COLOUR: a line across the terminal
rule() {
  printf '%s' "$1"
  i=0
  while [ "$i" -lt "$cols" ]; do printf '─'; i=$((i + 1)); done
  printf '%s\n' "$off"
}

# started AGENT JSON: tells Pinrail the session its run is in, as the
# agent's session-start hook does, with this process as the agent's own
started() {
  pinrail="$(cd "$(dirname "$0")/../../.." && pwd)/cli/target/debug/pinrail"
  [ -x "$pinrail" ] || return 0
  "$pinrail" hook "$1" session-start <<JSON
$2
JSON
}

draw() {
  set -- $(stty size 2>/dev/null)
  rows=${1:-30}
  cols=${2:-100}
  printf '%s[H%s[2J%s[3J' "$esc" "$esc" "$esc"
  # the latest of the conversation, as much as fits above the input box
  body | tail -n $((rows - FOOT))
  printf '%s[%d;1H' "$esc" $((rows - FOOT + 1))
  footer
  printf '%s[%d;%dH' "$esc" $((rows - FOOT + PROMPT_ROW)) "$PROMPT_COL"
}

run_screen() {
  printf '%s]7501;state=working%s\\' "$esc" "$esc"
  draw
  trap draw WINCH
  # whatever is typed stays unread: the agent is in the middle of a turn
  while :; do
    sleep 3600 &
    wait $!
  done
}
