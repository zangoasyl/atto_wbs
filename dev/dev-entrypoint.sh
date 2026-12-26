#!/usr/bin/env bash
# Wählt die Datenbank (ATTO_DB=pg|mysql) und übergibt an Redmines Startskript.
set -e
cp "/usr/src/redmine/config/database.${ATTO_DB:-pg}.yml" /usr/src/redmine/config/database.yml
exec /docker-entrypoint.sh "$@"
