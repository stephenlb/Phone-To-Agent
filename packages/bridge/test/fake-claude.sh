#!/bin/sh
# Checks the flags the adapter must always pass, then prints Claude's output format.
case "$*" in "-p --output-format stream-json --verbose --include-partial-messages"*) ;; *) echo "bad flags: $*" >&2; exit 9 ;; esac
case "$*" in *--fail*) kind=claude-error ;; *) kind=claude ;; esac
exec node "$(dirname "$0")/fake-agent.js" "$kind" "$@"
