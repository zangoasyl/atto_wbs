# frozen_string_literal: true

# Testdaten für das Entwicklungssystem. Wiederholbar: legt nichts doppelt an.
# Aufruf über dev/seed [500|2000].

# Ausnahme: der Wegwerf-Container von dev/prod-check (Produktionsmodus), der das ausdrücklich verlangt.
unless Rails.env.development? || ENV['ATTO_WBS_SEED_ANYWHERE'] == 'wegwerf-system'
  abort 'dev/seed.rb setzt Kennwörter auf bekannte Werte und läuft deshalb nur im Entwicklungssystem (RAILS_ENV=development).'
end

PASSWORD = 'attowbs-dev'
size_arg = ARGV.first.to_s

ActionMailer::Base.perform_deliveries = false
Redmine::DefaultData::Loader.load('de') if Redmine::DefaultData::Loader.no_data?

Setting.default_language = 'de'
Setting.host_name = ENV['ATTO_WBS_HOST'].presence || '127.0.0.1:3777'

admin = User.find_by!(login: 'admin')
admin.password = admin.password_confirmation = PASSWORD
admin.must_change_passwd = false
admin.language = 'de'
admin.save!

# Die Browser-Tests legen ihre Projekte über die REST-Schnittstelle an und
# brauchen dafür einen festen Schlüssel.
API_KEY = "attowbsdevapikey#{'0' * 24}" # Redmine nimmt nur Buchstaben und Ziffern an
Setting.rest_api_enabled = '1'
unless Token.exists?(user_id: admin.id, action: 'api', value: API_KEY)
  Token.where(user_id: admin.id, action: 'api').delete_all
  # Redmine würfelt den Wert beim Anlegen selbst; deshalb danach festsetzen.
  Token.create!(user: admin, action: 'api').update_column(:value, API_KEY)
end
User.current = admin

# Die Nachfrage nach einem Speichern (settle) sagt „nichts gespeichert“ nur für Stände, die jünger sind als die
# Tabelle dazu (samt einer Stunde Reserve). In einem frischen System gälte das für keinen: Hier gibt es sie schon länger.
AttoWbsSave.where(AttoWbsSave::MARKER).update_all(begun_at: 60.days.ago.to_i)

def ensure_user(login, first, last)
  User.find_by(login: login) || User.new(firstname: first, lastname: last, mail: "#{login}@example.net", language: 'de').tap do |u|
    u.login = login
    u.password = u.password_confirmation = PASSWORD
    u.save!
  end
end

alice = ensure_user('alice', 'Alice', 'Ahrens')
bob   = ensure_user('bob', 'Bob', 'Brandt')
carol = ensure_user('carol', 'Carol', 'Clausen')
dave  = ensure_user('dave', 'Dave', 'Dorn')

manager, developer, reporter = Role.givable.order(:position).first(3)
# Eine Rolle, die nur ansehen darf: Tickets und Karte, sonst nichts.
reader = Role.find_by(name: 'Leser') || Role.create!(name: 'Leser', issues_visibility: 'default', permissions: [:view_issues])
[manager, developer, reporter, reader].each { |r| r.add_permission!(:view_atto_wbs) }
manager.add_permission!(:edit_atto_wbs_layout)

# Für die Seitenleiste: ein freiwilliges Textfeld an allen Trackern und ein
# Tracker mit einem Pflichtfeld. Bestehende Projekte bekommen den Tracker
# nicht; die Browser-Tests legen ihre Projekte mit allen Trackern an.
auftrag = Tracker.find_by(name: 'Auftrag') || Tracker.new(name: 'Auftrag').tap do |tracker|
  tracker.default_status = IssueStatus.order(:position).first
  tracker.save!
  tracker.copy_workflow_rules(Tracker.where.not(id: tracker.id).order(:position).first)
end
kunde = IssueCustomField.find_by(name: 'Kunde') ||
        IssueCustomField.create!(name: 'Kunde', field_format: 'string', is_for_all: true, visible: true, editable: true)
kunde.update!(trackers: Tracker.all) unless kunde.trackers.count == Tracker.count
kostenstelle = IssueCustomField.find_by(name: 'Kostenstelle') ||
               IssueCustomField.create!(name: 'Kostenstelle', field_format: 'string', is_required: true, is_for_all: true,
                                        visible: true, editable: true)
kostenstelle.update!(trackers: [auftrag]) unless kostenstelle.trackers.to_a == [auftrag]

MODULES = %w[issue_tracking time_tracking gantt calendar atto_wbs].freeze

def ensure_project(identifier, name, parent: nil)
  project = Project.find_by(identifier: identifier) || Project.new(name: name, identifier: identifier, is_public: false).tap do |p|
    p.trackers = Tracker.all
    p.save!
    p.set_parent!(parent) if parent
  end
  project.enabled_module_names = MODULES
  project
end

def ensure_member(project, user, role)
  return if Member.exists?(project: project, user: user)

  Member.create!(project: project, user: user, roles: [role])
end

alpha    = ensure_project('alpha', 'Alpha')
backend  = ensure_project('alpha-backend', 'Alpha Backend', parent: alpha)
frontend = ensure_project('alpha-frontend', 'Alpha Frontend', parent: alpha)
leer     = ensure_project('leer', 'Leer')
fremd    = ensure_project('fremd', 'Fremd')

[alpha, backend, frontend, leer, fremd].each do |project|
  ensure_member(project, alice, manager)
  ensure_member(project, bob, developer)
  ensure_member(project, carol, reporter)
  ensure_member(project, dave, reader)
end

v1 = Version.find_or_create_by!(project: alpha, name: 'Version 1.0') { |v| v.effective_date = Date.today + 30; v.sharing = 'descendants' }
v2 = Version.find_or_create_by!(project: alpha, name: 'Version 2.0') { |v| v.effective_date = Date.today + 120; v.sharing = 'descendants' }

# Erzeugt einen Ticketbaum mit festem Zufallsstartwert, damit jeder Lauf
# dieselben Daten ergibt.
class SeedTree
  THEMES = %w[Konzept Architektur Datenmodell Schnittstellen Oberfläche Berechtigungen Import Export
              Berichte Suche Benachrichtigungen Migration Tests Dokumentation Schulung Rollout
              Betrieb Überwachung Sicherung Abnahme].freeze
  VERBS = ['entwerfen', 'abstimmen', 'umsetzen', 'prüfen', 'dokumentieren', 'überarbeiten', 'freigeben',
           'vorbereiten', 'auswerten', 'einführen'].freeze

  # limit: mehr Tickets legt der Baum nicht an (nil: so viele, wie die Form ergibt).
  def initialize(project, seed:, assignees:, versions:, limit: nil)
    @project = project
    @limit = limit
    @rng = Random.new(seed)
    @assignees = assignees
    @versions = versions
    @trackers = project.trackers.to_a
    @open = IssueStatus.where(is_closed: false).order(:position).to_a
    @closed = IssueStatus.where(is_closed: true).order(:position).to_a
    @priorities = IssuePriority.active.order(:position).to_a
    @activity = TimeEntryActivity.active.first
    @count = 0
  end

  attr_reader :count

  # shape: Anzahl Kinder je Ebene, z. B. [6, 4, 3, 2]
  def build(shape, parent: nil, path: [])
    kids = shape.first
    return if kids.nil?

    span = parent ? @rng.rand((kids / 2.0).ceil..kids) : kids
    span.times do |i|
      break if @limit && @count >= @limit

      leaf = shape.size == 1 || (parent && @rng.rand < 0.35)
      issue = create(parent, path + [i], leaf)
      build(shape.drop(1), parent: issue, path: path + [i]) unless leaf
    end
  end

  def create(parent, path, leaf, subject: nil)
    closed = leaf && @rng.rand < 0.25
    issue = Issue.new(project: @project, author: User.current)
    issue.tracker = @trackers[@rng.rand(@trackers.size)]
    issue.subject = subject || "#{THEMES[(path.first + path.size * 3) % THEMES.size]} #{VERBS[@rng.rand(VERBS.size)]} #{path.map { |n| n + 1 }.join('.')}"
    issue.parent_issue_id = parent&.id
    issue.status = closed ? @closed[@rng.rand(@closed.size)] : @open[@rng.rand(@open.size)]
    issue.priority = @priorities[[@rng.rand(@priorities.size), @rng.rand(@priorities.size)].min]
    issue.assigned_to = @assignees[@rng.rand(@assignees.size + 1)]
    issue.fixed_version = @versions[@rng.rand(@versions.size + 1)]
    if leaf
      start = Date.today + @rng.rand(-40..20)
      issue.start_date = start
      issue.due_date = start + @rng.rand(3..30) if @rng.rand < 0.8
      issue.estimated_hours = [2, 4, 8, 16, 24, 40][@rng.rand(6)] if @rng.rand < 0.75
      issue.done_ratio = closed ? 100 : [0, 0, 10, 30, 50, 80][@rng.rand(6)]
    end
    # Pflichtfelder (z. B. „Kostenstelle“ an einem der Tracker) brauchen einen Wert.
    missing = issue.editable_custom_field_values.select { |value| value.custom_field.is_required? && value.value.blank? }
    issue.custom_field_values = missing.to_h { |value| [value.custom_field_id.to_s, 'K-000'] } if missing.any?
    issue.save!
    @count += 1
    if leaf && issue.estimated_hours && @activity && @rng.rand < 0.5
      TimeEntry.create!(project: @project, issue: issue, user: User.current, author: User.current, activity: @activity,
                        spent_on: Date.today - @rng.rand(0..20), hours: (issue.estimated_hours * @rng.rand(0.2..1.3)).round(1))
    end
    issue
  end
end

assignees = [alice, bob]
versions = [v1, v2]

Mailer.with_deliveries(false) do
  unless alpha.issues.exists?
    tree = SeedTree.new(alpha, seed: 42, assignees: assignees, versions: versions)
    tree.build([7, 4, 3, 2])
    tree.create(nil, [90], true, subject: %(<img src=x onerror=alert(1)> & "Sonderzeichen" 🚀))
    tree.create(nil, [91], true, subject: "Sehr langer Betreff #{'mit vielen Wörtern ' * 12}Ende")

    outside = SeedTree.new(fremd, seed: 7, assignees: assignees, versions: []).create(nil, [0], false, subject: 'Rahmenvertrag (fremdes Projekt)')
    previous = Setting.cross_project_subtasks
    Setting.cross_project_subtasks = 'system'
    tree.create(outside, [92], true, subject: 'Zuarbeit zum Rahmenvertrag')
    Setting.cross_project_subtasks = previous

    leaves = alpha.issues.where('rgt - lft = 1').order(:id).limit(6).to_a
    IssueRelation.create!(issue_from: leaves[0], issue_to: leaves[1], relation_type: 'blocks')
    IssueRelation.create!(issue_from: leaves[2], issue_to: leaves[3], relation_type: 'blocks')
    puts "Alpha: #{tree.count + 1} Tickets"
  end
  unless backend.issues.exists?
    tree = SeedTree.new(backend, seed: 43, assignees: assignees, versions: versions)
    tree.build([5, 4, 2])
    puts "Alpha Backend: #{tree.count} Tickets"
  end
  unless frontend.issues.exists?
    tree = SeedTree.new(frontend, seed: 44, assignees: assignees, versions: versions)
    tree.build([5, 3, 3])
    puts "Alpha Frontend: #{tree.count} Tickets"
  end

  if %w[500 2000].include?(size_arg)
    big = ensure_project("last-#{size_arg}", "Last #{size_arg}")
    ensure_member(big, alice, manager)
    ensure_member(big, bob, developer) # Tickets werden auch bob zugewiesen
    target = size_arg.to_i
    # Ein Projekt mit einer anderen Zahl an Tickets (abgebrochener Lauf, ältere Fassung) wird geleert und neu gefüllt.
    big.issues.where(parent_id: nil).find_each(&:destroy) if big.issues.exists? && big.issues.count != target
    unless big.issues.exists?
      tree = SeedTree.new(big, seed: target, assignees: assignees, versions: [], limit: target)
      # Je Durchgang vier Hauptäste, bis die Zahl erreicht ist.
      tree.build([4, 6, 5, 3]) while tree.count < target
      puts "#{big.name}: #{tree.count} Tickets"
    end
  end
end

# Unter welcher Adresse dieses Redmine zu erreichen ist, weiß nur, wer das Skript ruft: Port und
# Unterpfad legt die Umgebung fest. dev/seed und dev/prod-check nennen sie in ATTO_WBS_URL. Ohne sie
# steht hier keine Adresse – besser keine als die eines anderen Redmine.
address = ENV['ATTO_WBS_URL'].presence
puts ["Fertig. Anmeldung: admin / #{PASSWORD} (ebenso alice, bob, carol, dave)", address].compact.join(' – ')
