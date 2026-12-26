# frozen_string_literal: true

# Für dev/prod-check: hält fest, was attoWBS auf dem Server hinterlässt, und prüft es.
# Aufruf im Container: ATTO_WBS_LEFTOVERS=installed|removed|reinstalled bin/rails runner - < dev/prod-leftovers.rb
#
# Nach der Deinstallation (README, „Deinstallieren“) bleibt, was Redmine selbst über das Plugin führt:
#   settings           die Einstellungen des Plugins (plugin_atto_wbs) und, falls so eingestellt,
#                      attoWBS als Modul für neue Projekte (default_projects_modules)
#   enabled_modules    das Modul atto_wbs in den Projekten
#   roles.permissions  die Rechte view_atto_wbs und edit_atto_wbs_layout
#   public/assets/plugin_assets/atto_wbs   Redmines übersetzte Kopien von Skript und Stylesheet
# Weg sind die Tabellen des Plugins, seine Einträge in schema_migrations und der Ordner
# plugins/atto_wbs. Sonst nennt nichts das Plugin: keine weitere Textspalte der Datenbank und kein
# Dateiname unter Redmine.
#
#   installed    Alles, was bleiben wird, ist da (sonst prüfte der Lauf nichts) und wird gemerkt.
#   removed      Das Gemerkte steht unverändert da, alles andere ist weg.
#   reinstalled  Das Gemerkte steht unverändert da; die Tabellen sind wieder da und leer.

require 'json'

MEMO = '/tmp/atto_wbs-leftovers.json'
TABLES = %w[atto_wbs_frame_nodes atto_wbs_frames atto_wbs_nodes atto_wbs_saves].freeze
MIGRATIONS = %w[1-atto_wbs 2-atto_wbs 3-atto_wbs].freeze
RIGHTS = %w[view_atto_wbs edit_atto_wbs_layout].freeze
PLUGIN = 'plugins/atto_wbs'
COPIES = 'public/assets/plugin_assets/atto_wbs'
LABELS = {
  'settings' => 'Einstellungen des Plugins (settings, plugin_atto_wbs)',
  'preset' => 'Module für neue Projekte (settings, default_projects_modules)',
  'modules' => 'Projekte mit dem Modul (enabled_modules)',
  'rights' => 'Rollen mit den Rechten (roles.permissions)',
  'copies' => "Redmines Kopien von Skript und Stylesheet (#{COPIES})"
}.freeze

phase = ENV.fetch('ATTO_WBS_LEFTOVERS')
db = ActiveRecord::Base.connection
setting = ->(name) { db.select_value("SELECT value FROM settings WHERE name = #{db.quote(name)}") }

# Was bleiben darf.
kept = JSON.parse(JSON.generate(
  'settings' => setting.call('plugin_atto_wbs'),
  'preset' => setting.call('default_projects_modules'),
  'modules' => db.select_values("SELECT project_id FROM enabled_modules WHERE name = 'atto_wbs' ORDER BY project_id").map(&:to_i),
  'rights' => RIGHTS.to_h { |right| [right, Role.order(:id).select { |role| role.permissions.include?(right.to_sym) }.map(&:id)] },
  'copies' => Dir.glob('*', base: Rails.root.join(COPIES)).sort
))

# Was mit der Deinstallation geht und mit der Installation wiederkommt.
tables = db.tables.grep(/atto_wbs/).sort
migrations = db.select_values("SELECT version FROM schema_migrations WHERE version LIKE '%atto_wbs%'").sort
# (atto_wbs_saves zählt nicht mit: Dort steht immer eine Zeile, seit wann es die Tabelle gibt.)
rows = (tables - ['atto_wbs_saves']).sum { |table| db.select_value("SELECT COUNT(*) FROM #{db.quote_table_name(table)}").to_i }

# Und sonst: jede Textspalte der Datenbank, in der das Plugin genannt ist (mit der Zahl der Zeilen),
# und jeder Ort unter Redmine, der seinen Namen trägt.
spots = db.tables.sort.each_with_object({}) do |table, found|
  db.columns(table).select { |column| %i[string text].include?(column.type) }.each do |column|
    name = db.quote_column_name(column.name)
    values = db.select_values("SELECT #{name} FROM #{db.quote_table_name(table)} WHERE #{name} LIKE '%tto%bs%'")
    hits = values.grep(/atto_wbs|AttoWbs/).size
    found["#{table}.#{column.name}"] = hits if hits.positive?
  end
end
named = Dir.glob('**/*atto_wbs*', base: Rails.root).sort
places = named.reject { |path| named.any? { |other| path.start_with?("#{other}/") } }

allowed_spots = {
  'enabled_modules.name' => kept['modules'].size,
  'roles.permissions' => kept['rights'].values.flatten.uniq.size,
  'settings.name' => kept['settings'] ? 1 : 0,
  'settings.value' => kept['preset'].to_s.include?('atto_wbs') ? 1 : 0
}.select { |_, count| count.positive? }

problems = []
expect = lambda do |what, found, wanted|
  problems << "#{what}: erwartet #{wanted.inspect}, gefunden #{found.inspect}" unless found == wanted
end
unchanged = lambda do
  memo = JSON.parse(File.read(MEMO))
  memo.each { |key, before| expect.call("#{LABELS.fetch(key)} wie vor der Deinstallation", kept[key], before) }
end

case phase
when 'installed', 'reinstalled'
  expect.call('Tabellen des Plugins', tables, TABLES)
  expect.call('Einträge des Plugins in schema_migrations', migrations, MIGRATIONS)
  expect.call('Textspalten, die das Plugin nennen', spots, allowed_spots.merge('schema_migrations.version' => MIGRATIONS.size).sort.to_h)
  expect.call('Orte unter Redmine, die den Namen des Plugins tragen', places, [PLUGIN, COPIES])
  if phase == 'installed'
    # Ohne diese Reste hätte die Prüfung nach der Deinstallation nichts zu prüfen.
    problems << "Nie gespeichert: #{LABELS['settings']}" unless kept['settings']
    problems << "attoWBS fehlt: #{LABELS['preset']}" unless kept['preset'].to_s.include?('atto_wbs')
    problems << "Keine: #{LABELS['modules']}" if kept['modules'].empty?
    RIGHTS.each { |right| problems << "Keine Rolle hat das Recht #{right} (roles.permissions)" if kept['rights'][right].empty? }
    problems << "Fehlen: #{LABELS['copies']}" if kept['copies'].empty?
    problems << 'Es ist keine Anordnung gespeichert (Tabellen des Plugins sind leer)' if rows.zero?
    File.write(MEMO, JSON.generate(kept)) if problems.empty?
  else
    unchanged.call
    expect.call('Zeilen in den Tabellen des Plugins (die Anordnung beginnt leer)', rows, 0)
  end
when 'removed'
  expect.call('Tabellen des Plugins', tables, [])
  expect.call('Einträge des Plugins in schema_migrations', migrations, [])
  unchanged.call
  expect.call('Textspalten, die das Plugin nennen', spots, allowed_spots.sort.to_h)
  expect.call('Orte unter Redmine, die den Namen des Plugins tragen', places, [COPIES])
else
  abort "Unbekannter Stand: #{phase} (installed, removed oder reinstalled)"
end

abort "FEHLER (Stand „#{phase}“):\n#{problems.map { |problem| "  - #{problem}" }.join("\n")}" if problems.any?

puts "In Redmines Tabellen: Einstellungen des Plugins; attoWBS als Modul für neue Projekte; Modul aktiv " \
     "(Projekte: #{kept['modules'].size}); Rechte #{RIGHTS.map { |right| "#{right} (Rollen: #{kept['rights'][right].size})" }.join(', ')}."
puts "Auf der Platte: #{places.join(', ')}."
puts({
  'installed' => "Dazu die Tabellen des Plugins (#{tables.size}, Zeilen: #{rows}) und seine Einträge in schema_migrations (#{migrations.size}).",
  'removed' => 'Das alles steht da wie vor der Deinstallation. Tabellen und Einträge in schema_migrations sind weg; sonst nennt nichts mehr das Plugin.',
  'reinstalled' => 'Das alles steht da wie vor der Deinstallation; die Tabellen des Plugins sind wieder da und leer.'
}.fetch(phase))
