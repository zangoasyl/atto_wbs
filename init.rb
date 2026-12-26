# frozen_string_literal: true

Redmine::Plugin.register :atto_wbs do
  name 'attoWBS'
  author 'zangoasyl'
  author_url 'https://github.com/zangoasyl'
  url 'https://github.com/zangoasyl/atto_wbs'
  # Der Text für Sprachen, die das Plugin nicht kennt; Deutsch und Englisch stehen in config/locales.
  description 'Mind map of the issue hierarchy: create, re-parent, arrange, evaluate.'
  version AttoWbs::VERSION
  requires_redmine version_or_higher: '7.0.0'

  settings default: { 'max_issues' => AttoWbs::TreeBuilder::DEFAULT_MAX_ISSUES.to_s }
                     .merge(AttoWbs::WarningRules::SETTING_DEFAULTS),
           partial: 'settings/atto_wbs_settings'

  project_module :atto_wbs do
    # Lese-Recht: gilt auch in geschlossenen Projekten und für Gäste. Nur
    # Aktionen aufnehmen, die es gibt und die nichts verändern oder jede
    # Änderung selbst mit Redmines Ticket-Rechten prüfen. apply tut das:
    # Wer die Karte sieht, darf den Endpunkt rufen; was er an Tickets ändern
    # darf, entscheidet AttoWbs::ChangeApplier je Änderung. comment ebenso:
    # AttoWbs::Commenter prüft Redmines Recht für Kommentare am Ticket.
    # settle gehört zu apply: Es sagt, was aus einem eigenen Speichern wurde.
    permission :view_atto_wbs, { atto_wbs: [:show, :data, :token, :details, :query, :apply, :settle, :comment] }, read: true
    permission :edit_atto_wbs_layout, {}, require: :loggedin
  end

  menu :project_menu, :atto_wbs, { controller: 'atto_wbs', action: 'show' },
       caption: :label_atto_wbs, after: :gantt, param: :project_id
end

# Redmines Plugin-Liste zeigt die Beschreibung in der Sprache der Person. Redmine kennt dafür nur
# einen festen Text; die Übersetzung holt deshalb erst der Aufruf.
Redmine::Plugin.find(:atto_wbs).define_singleton_method(:description) do |*args|
  args.empty? ? I18n.t(:atto_wbs_plugin_description, default: super()) : super(*args)
end
