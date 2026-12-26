# Entwicklungs- und Test-Image für attoWBS: Redmine 7.0.4 mit allen Gem-Gruppen
# (auch development und test) und beiden Datenbankadaptern.
FROM redmine:7.0.4

RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential libpq-dev default-libmysqlclient-dev libyaml-dev pkg-config \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/redmine

COPY --chown=redmine:redmine database.pg.yml database.mysql.yml configuration.yml config/
COPY dev-entrypoint.sh /dev-entrypoint.sh

# Redmines Gemfile liest die Adapter aus database.yml: beide eintragen, damit
# pg und mysql2 installiert werden.
RUN printf 'a:\n  adapter: postgresql\nb:\n  adapter: mysql2\n' > config/database.yml \
 && bundle config unset without \
 && gosu redmine bundle install \
 && rm config/database.yml \
 && chmod +x /dev-entrypoint.sh

ENTRYPOINT ["/dev-entrypoint.sh"]
CMD ["rails", "server", "-b", "0.0.0.0"]
