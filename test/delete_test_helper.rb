# frozen_string_literal: true

require File.expand_path('test_helper', __dir__)

# Hilfen für die Tests zum Löschen (change_applier_delete_test.rb, change_applier_seen_test.rb).
#
# Fixtures wie in change_applier_test.rb: jsmith (2) ist Manager in Projekt 1 und im Unterprojekt 5,
# dlopper (3) Entwickler in Projekt 1.
module AttoWbsDeleteTestHelper
  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @jsmith = User.find(2)
    @dlopper = User.find(3)
    User.current = nil
  end

  def teardown
    User.current = nil
  end

  # Eine Anfrage (Portion) der Karte.
  def apply(*changes, user: @jsmith)
    AttoWbs::ChangeApplier.new(@project, user).call(JSON.parse(changes.flatten.to_json))
  end

  def update(id, base, attrs)
    { op: 'update', id: id, base: base, attrs: attrs }
  end

  def generate(attrs = {})
    Issue.generate!({ project_id: 1, tracker_id: 1 }.merge(attrs))
  end

  # Führt den Block als diese Person aus – Redmine nimmt für den Verlauf der Obertickets User.current.
  def as(user)
    User.current = user
    yield
  ensure
    User.current = nil
  end

  # Ändert ein Ticket über Redmine, mit Eintrag im Verlauf – wie das Ticket-Formular.
  def change_as(user, issue, notes: '', **attrs)
    as(user) do
      record = Issue.find(issue.id)
      record.init_journal(user, notes)
      record.assign_attributes(attrs)
      record.save!
    end
  end

  # Verknüpft zwei Tickets wie Redmines Ticket-Seite.
  def relate_as(user, from, to, type = IssueRelation::TYPE_RELATES)
    as(user) do
      relation = IssueRelation.new(issue_from: Issue.find(from.id), issue_to: Issue.find(to.id), relation_type: type)
      relation.init_journals(user)
      relation.save!
    end
  end

  def stamp(issue)
    Issue.find(issue.id).updated_on.utc.iso8601
  end

  def outcome(result)
    [result[:status], result[:reason]].compact
  end
end

# Löschaufträge, wie die Karte sie aus ihrem Stand zusammenstellt (overlay.js) – hier aus dem echten (TreeBuilder).
module AttoWbsDeleteOrders
  # Wie SEEN_FIELDS in frontend/src/model/overlay.js.
  FIELDS = %w[project_id parent_id subject tracker_id status_id priority_id assigned_to_id fixed_version_id author_id
              start_date due_date estimated_hours done_ratio lock_version journal mark].freeze

  # Die Karte lädt. Vorher altern alle Tickets um eine Stunde und ihr Verlauf mit: Jede spätere Änderung bewegt den
  # Stempel sicher.
  def card(user: @jsmith, age: true)
    if age
      Issue.update_all(updated_on: 1.hour.ago)
      Journal.update_all(created_on: 2.hours.ago)
    end
    JSON.parse(AttoWbs::TreeBuilder.new(@project, user).call.to_json)
  end

  def row(card, issue)
    card['issues'].find { |item| item['id'] == issue.id }
  end

  def below(card, id)
    card['issues'].select { |item| item['parent_id'] == id }.flat_map { |item| [item, *below(card, item['id'])] }
  end

  # Der Löschauftrag, wie ihn die Karte mit diesem Stand schickt. leaving: Unteraufgaben, die vorher wegziehen sollen,
  # samt dem, was darunter hängt: Ihr Löschen hat die Person nicht entschieden.
  def delete(issue, card, leaving: [])
    top = row(card, issue)
    seen = below(card, issue.id)
    gone = leaving.flat_map { |item| [item.id, *below(card, item.id).map { |child| child['id'] }] }
    doomed = seen.reject { |item| gone.include?(item['id']) }
    { op: 'delete', id: issue.id, base: {
      updated_on: top['updated_on'], descendants: doomed.map { |item| item['id'] },
      stamps: doomed.to_h { |item| [item['id'], item['updated_on']] },
      mark: card['journal_mark'], project_id: top['project_id'],
      seen: { fields: FIELDS, rows: [top, *doomed].to_h { |item| [item['id'], item.merge('mark' => card['journal_mark']).values_at(*FIELDS)] } }, leaving: leaving.map(&:id)
    } }
  end
end
