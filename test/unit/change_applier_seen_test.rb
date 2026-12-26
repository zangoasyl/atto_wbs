# frozen_string_literal: true

require File.expand_path('../delete_test_helper', __dir__)

# Löschen mit dem gesehenen Stand: Der Auftrag trägt je Ticket – für das gelöschte und für jedes, das die Person
# darunter sah – die Zeile, die die Karte geladen hatte (base.seen): die Kernwerte, die Zählung der Fassungen
# (lock_version) und die Verlaufsmarke DIESES Tickets (journal). Weicht in Redmine etwas davon ab, braucht jede
# Abweichung eine eigene Erklärung im Verlauf (siehe AttoWbs::SeenCheck); sonst ist es ein Konflikt.
#
# Die Aufträge entstehen hier aus dem echten Stand (TreeBuilder), so wie overlay.js sie zusammenstellt.
class AttoWbsChangeApplierSeenTest < ActiveSupport::TestCase
  include AttoWbsTestHelper
  include AttoWbsDeleteTestHelper
  include AttoWbsDeleteOrders

  def journals(issue, card)
    Journal.where(journalized_type: 'Issue', journalized_id: issue.id).where('id > ?', card['journal_mark']).order(:id)
  end

  def assert_deleted(issue, card, **options)
    assert_equal ['deleted'], outcome(apply(delete(issue, card, **options)).first)
    assert_not Issue.exists?(issue.id)
  end

  # reason: der Grund des Konflikts; ids: welche Unteraufgaben er nennt.
  # Würde gelöscht – und dann doch nicht.
  def assert_deleted_in_trial(issue, card)
    Issue.transaction(requires_new: true) do
      assert_deleted(issue, card)
      raise ActiveRecord::Rollback
    end
  end

  def assert_conflict(issue, card, reason = 'changed', ids: nil, message: nil, **options)
    result = apply(delete(issue, card, **options)).first
    assert_equal ['conflict', reason], outcome(result), message
    assert_equal ids.map(&:id).sort, result[reason == 'descendants' ? :unseen : :changed], message if ids
    assert Issue.exists?(issue.id)
  end

  # --- Annahmen über Redmine, auf denen die Regel beruht ---

  test 'Redmine: Folgt ein Ticket einem anderen, steht dessen Verschiebung mit der handelnden Person im Verlauf des Folgetickets' do
    first = generate(start_date: Date.today, due_date: Date.today + 5)
    follower = generate
    relate_as(@dlopper, first, follower, IssueRelation::TYPE_PRECEDES)
    seen = card
    change_as(@jsmith, first, due_date: Date.today + 12)
    assert_not_equal row(seen, follower)['start_date'], follower.reload.start_date.to_s
    assert_equal [[@jsmith.id, %w[due_date start_date]]], (journals(follower, seen).map { |j| [j.user_id, j.details.map(&:prop_key).sort] })
  end

  test 'Redmine: Folgt ein Ticket einem Oberticket, verschiebt eine Unteraufgabe dort es ohne Verlaufseintrag' do
    first = generate
    child = generate(parent_issue_id: first.id, start_date: Date.today, due_date: Date.today + 5)
    follower = generate
    relate_as(@dlopper, first, follower, IssueRelation::TYPE_PRECEDES)
    seen = card
    change_as(@jsmith, child, due_date: Date.today + 12)
    assert_not_equal row(seen, follower)['start_date'], follower.reload.start_date.to_s
    assert_empty journals(follower, seen)
    assert_empty journals(first, seen)
  end

  test 'Redmine: Bekommt ein Oberticket einen Vorgänger, verschieben sich seine Unteraufgaben ohne Verlaufseintrag' do
    first = generate(start_date: Date.today, due_date: Date.today + 5)
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    relate_as(@dlopper, first, parent, IssueRelation::TYPE_PRECEDES)
    assert_not_equal row(seen, child)['start_date'], child.reload.start_date.to_s
    assert_empty journals(child, seen)
    assert_equal [@dlopper.id], journals(parent, seen).map(&:user_id)
  end

  test 'Redmine: Wer eine Notiz bearbeitet, steht in updated_by_id – Stempel und Fassung des Tickets bleiben' do
    issue = generate
    change_as(@dlopper, issue, notes: 'Erste Fassung')
    before = Issue.find(issue.id)
    edit_note_as(@dlopper, issue, 'Zweite Fassung')
    after = Issue.find(issue.id)
    assert_equal [before.updated_on, before.lock_version], [after.updated_on, after.lock_version]
    assert_equal @dlopper.id, Journal.where(journalized_id: issue.id).last.updated_by_id
  end

  test 'Redmine: Ändere ich ein Ticket, trägt Redmine die zugewiesene Person von selbst als Beobachter ein' do
    Role.find(2).add_permission!(:add_issue_watchers)
    @dlopper.pref.update!(auto_watch_on: ['issue_assigned_to_me'])
    issue = generate(assigned_to_id: @dlopper.id)
    Watcher.where(watchable_type: 'Issue', watchable_id: issue.id).delete_all
    change_as(@jsmith, issue, subject: 'Von mir')
    assert_equal [@dlopper.id], Watcher.where(watchable_type: 'Issue', watchable_id: issue.id).pluck(:user_id)
  end

  # --- Punkt 8: Jeder abweichende Wert braucht eine eigene Erklärung ---

  test 'löschen: Eine fremde Verschiebung über eine Beziehung am Oberticket ist ein Konflikt – ein eigener Eintrag zu einem anderen Feld erklärt sie nicht' do
    first = generate(start_date: Date.today, due_date: Date.today + 5)
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    relate_as(@dlopper, first, parent, IssueRelation::TYPE_PRECEDES)
    change_as(@jsmith, child, description: 'Von mir, nur die Beschreibung')
    assert_equal [@jsmith.id], journals(child, seen).map(&:user_id)
    assert_conflict(child, seen)
    # Auch nicht mit einer eigenen Verschiebung, die danach kam und nicht stehen blieb.
    assert_conflict(parent, seen)
  end

  test 'löschen: Eine fremde Verschiebung, die über das Hochrechnen eines Vorgängers ankommt, ist ein Konflikt – mit und ohne eigenen Eintrag am Ticket' do
    first = generate
    child = generate(parent_issue_id: first.id, start_date: Date.today, due_date: Date.today + 5)
    follower = generate
    relate_as(User.find(1), first, follower, IssueRelation::TYPE_PRECEDES)
    seen = card
    change_as(@dlopper, child, due_date: Date.today + 12)
    assert_empty journals(follower, seen)
    assert_conflict(follower, seen)
    change_as(@jsmith, follower, description: 'Von mir')
    assert_conflict(follower, seen)
    # Auch eine eigene Verschiebung desselben Vorgängers verdeckt die fremde nicht.
    change_as(@jsmith, child, due_date: Date.today + 20)
    assert_conflict(follower, seen)
  end

  test 'löschen: Ändert jemand einen Kernwert ohne Verlaufseintrag, verdeckt ihn kein eigener Eintrag – weder am Ticket noch an einer Unteraufgabe' do
    others = { subject: 'Fremd', tracker_id: 3, status_id: 2, priority_id: 6, assigned_to_id: 3, fixed_version_id: 2, author_id: 3,
               start_date: Date.today + 40, due_date: Date.today + 50, estimated_hours: 7.5, done_ratio: 40 }
    others.each do |field, value|
      parent = generate
      child = generate(parent_issue_id: parent.id)
      leaf = generate(parent_issue_id: child.id)
      seen = card
      Issue.where(id: leaf.id).update_all(field => value, updated_on: Time.now)
      assert_not_equal row(seen, leaf)[field.to_s], JSON.parse(Issue.find(leaf.id).read_attribute(field).to_json), field
      change_as(@jsmith, leaf, description: 'Von mir')
      assert_conflict(leaf, seen, message: field)
      # Hochgerechnet steht der fremde Wert auch am Oberticket; sonst nennt der Konflikt die Unteraufgabe.
      result = apply(delete(parent, seen)).first
      assert_equal 'conflict', result[:status], field
      assert_equal [leaf.id], result[:changed], field
      assert Issue.exists?(leaf.id)
    end
    # Am Oberticket selbst, mit einem eigenen Eintrag nur an der Unteraufgabe (Probe P13).
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    Issue.where(id: parent.id).update_all(subject: 'Fremd, ohne Verlaufseintrag', updated_on: Time.now)
    change_as(@jsmith, child, description: 'Von mir')
    assert_conflict(parent, seen)
  end

  test 'löschen: Ein eigener Eintrag zu genau diesem Feld erklärt nur den Wert, den er gesetzt hat' do
    issue = generate(due_date: Date.today + 3)
    seen = card
    change_as(@jsmith, issue, due_date: Date.today + 10)
    Issue.where(id: issue.id).update_all(due_date: Date.today + 17)
    assert_conflict(issue, seen)
    Issue.where(id: issue.id).update_all(due_date: Date.today + 10)
    assert_deleted(issue, seen)
  end

  test 'löschen: Eigene Änderungen an jedem Kernwert sind kein Konflikt – am Ticket und an einer Unteraufgabe' do
    mine = { subject: 'Von mir', tracker_id: 3, status_id: 2, priority_id: 6, assigned_to_id: 3, fixed_version_id: 3,
             start_date: Date.today - 3, due_date: Date.today + 50, estimated_hours: 7.5, done_ratio: 40 }
    parent = generate
    child = generate(parent_issue_id: parent.id)
    leaf = generate(parent_issue_id: child.id)
    seen = card
    mine.each { |field, value| change_as(@jsmith, leaf, field => value) }
    change_as(@jsmith, leaf, due_date: nil, assigned_to_id: nil)
    differing = %w[start_date priority_id done_ratio].select { |field| row(seen, parent)[field] != JSON.parse(Issue.find(parent.id).read_attribute(field).to_json) }
    assert_equal %w[start_date priority_id done_ratio], differing # hochgerechnet, ohne Eintrag am Oberticket
    assert_deleted(parent, seen)
  end

  # --- Eigene Verschiebungen, die Redmine ohne Eintrag weiterreicht, bleiben ohne Konflikt ---

  test 'löschen: Verschiebt eine eigene Änderung das Ticket über einen hochgerechneten Vorgänger, ist das kein Konflikt' do
    first = generate
    child = generate(parent_issue_id: first.id, start_date: Date.today, due_date: Date.today + 5)
    follower = generate
    relate_as(@dlopper, first, follower, IssueRelation::TYPE_PRECEDES)
    seen = card
    change_as(@jsmith, child, due_date: Date.today + 12)
    assert_empty journals(follower, seen)
    assert_deleted(follower, seen)
  end

  test 'löschen: Verschiebt eine eigene Änderung ein Folgeticket mit Unteraufgaben, ist das kein Konflikt – Redmine verschiebt die Unteraufgaben ohne Eintrag' do
    first = generate(start_date: Date.today, due_date: Date.today + 5)
    parent = generate
    middle = generate(parent_issue_id: parent.id)
    leaf = generate(parent_issue_id: middle.id)
    relate_as(@dlopper, first, parent, IssueRelation::TYPE_PRECEDES)
    second = generate(start_date: Date.today, due_date: Date.today + 1)
    behind = generate(parent_issue_id: second.id)
    relate_as(@dlopper, parent, second, IssueRelation::TYPE_PRECEDES)
    seen = card
    change_as(@jsmith, first, due_date: Date.today + 12)
    [parent, middle, leaf, second, behind].each do |issue|
      assert_not_equal row(seen, issue)['start_date'], issue.reload.start_date.to_s
      assert_empty journals(issue, seen).select { |j| j.details.any? { |d| d.prop_key == 'start_date' } }
    end
    # Das Ende der Kette zuerst: Sein Vorgänger ist ein Oberticket, dessen Vorgänger die eigene Änderung trägt.
    assert_deleted(second, seen)
    assert_deleted(parent, seen)
  end

  test 'löschen: Mit eigenständigen Terminen der Obertickets verschiebt sich nur das Folgeticket selbst – und auch das ist mein Eintrag' do
    with_settings(parent_issue_dates: 'independent') do
      first = generate(start_date: Date.today, due_date: Date.today + 5)
      parent = generate(start_date: Date.today, due_date: Date.today)
      child = generate(parent_issue_id: parent.id, start_date: Date.today, due_date: Date.today)
      relate_as(@dlopper, first, parent, IssueRelation::TYPE_PRECEDES)
      seen = card
      change_as(@jsmith, first, due_date: Date.today + 12)
      assert_equal [@jsmith.id], journals(parent, seen).map(&:user_id)
      # Fremd und ohne Eintrag: Das Hochrechnen ist aus, also erklärt keine eigene Änderung darunter den Termin.
      Issue.where(id: parent.id).update_all(due_date: Date.today + 90)
      change_as(@jsmith, child, due_date: Date.today + 1)
      assert_conflict(parent, seen)
    end
  end

  test 'löschen: Ziehe ich alle Unteraufgaben heraus, erklärt das die hochgerechneten Werte, die am Ticket stehen bleiben' do
    parent = generate
    first = generate(parent_issue_id: parent.id, start_date: Date.today, due_date: Date.today + 5, priority_id: 6)
    second = generate(parent_issue_id: parent.id, start_date: Date.today + 1, due_date: Date.today + 2, priority_id: 4)
    seen = card
    [first, second].each { |item| assert_equal 'updated', apply(update(item.id, { parent_id: parent.id }, { parent_id: nil })).first[:status] }
    assert_not_equal row(seen, parent)['due_date'], parent.reload.due_date.to_s
    assert_not_equal row(seen, parent)['priority_id'], parent.priority_id
    assert_deleted(parent, seen, leaving: [first, second])
  end

  test 'löschen: Rechnet Redmine erst jetzt hoch, was vorher anders am Oberticket stand, erklärt das der Wert selbst' do
    parent = generate
    first = generate(parent_issue_id: parent.id, start_date: Date.today, due_date: Date.today + 5, priority_id: 6, done_ratio: 30, estimated_hours: 3)
    second = generate(parent_issue_id: parent.id, start_date: Date.today + 1, due_date: Date.today + 9, priority_id: 4, done_ratio: 80, estimated_hours: 1)
    leaf = generate(parent_issue_id: second.id, due_date: Date.today + 9, done_ratio: 80, estimated_hours: 4)
    # Bisher galten eigene Werte am Oberticket (die Einstellung kam erst später).
    Issue.where(id: parent.id).update_all(start_date: Date.today - 20, due_date: Date.today + 60, priority_id: 7, done_ratio: 10)
    seen = card
    change_as(@jsmith, first, notes: 'Nur ein Kommentar')
    now = Issue.find(parent.id)
    assert_equal [Date.today + 9, 6], [now.due_date, now.priority_id]
    assert_not_equal 10, now.read_attribute(:done_ratio)
    assert_empty journals(parent, seen)
    # Schreibt jemand danach einen anderen Wert ans Oberticket, ist das nicht mehr der hochgerechnete.
    { due_date: Date.today + 33, start_date: Date.today - 5, priority_id: 5, done_ratio: 11 }.each do |field, value|
      was = Issue.where(id: parent.id).pick(field)
      Issue.where(id: parent.id).update_all(field => value)
      assert_conflict(parent, seen, message: field)
      Issue.where(id: parent.id).update_all(field => was)
    end
    assert_deleted(parent, seen)
    assert_not Issue.exists?(leaf.id)
  end

  test 'löschen: Nehme ich ein Oberticket in ein anderes Projekt mit, erklärt das auch die Version, die dort nicht gilt' do
    parent = generate
    child = generate(parent_issue_id: parent.id, fixed_version_id: 3)
    seen = card
    change_as(@jsmith, parent, project_id: 5)
    assert_equal [5, nil], [child.reload.project_id, child.fixed_version_id]
    assert_empty journals(child, seen)
    assert_deleted(child, seen)
  end

  test 'löschen: Der Fortschritt, den der Status vorgibt, braucht keine Erklärung' do
    IssueStatus.where(id: 1).update_all(default_done_ratio: 20)
    with_settings(issue_done_ratio: 'issue_status') do
      issue = generate(status_id: 1)
      Issue.where(id: issue.id).update_all(done_ratio: 0) # die Einstellung kam erst später
      seen = card
      change_as(@jsmith, issue, subject: 'Von mir')
      assert_equal 20, Issue.where(id: issue.id).pick(:done_ratio)
      assert_deleted(issue, seen)
    end
  end

  test 'löschen: Ein Feld, das der Tracker nicht führt, leert Redmine beim nächsten Speichern – das ist kein Konflikt' do
    issue = generate(estimated_hours: 4)
    seen = card
    Tracker.find(1).update!(core_fields: Tracker::CORE_FIELDS - ['estimated_hours'])
    change_as(@jsmith, issue, subject: 'Von mir')
    assert_nil Issue.find(issue.id).estimated_hours
    assert_deleted(issue, seen)
  end

  test 'löschen: Hat jemand eine Unteraufgabe herausgezogen, der das Oberticket nicht sieht, ist das ein Konflikt – auch neben einem eigenen Eintrag' do
    parent = generate(is_private: true, author_id: 1)
    child = generate(parent_issue_id: parent.id, start_date: Date.today, due_date: Date.today + 3)
    other = generate(parent_issue_id: parent.id)
    seen = card
    assert_not Issue.find(parent.id).visible?(@dlopper)
    change_as(@dlopper, child, parent_issue_id: nil)
    change_as(@jsmith, other, description: 'Von mir')
    assert_empty journals(parent, seen)
    assert_conflict(parent, seen, 'gone')
  end

  # --- Punkt 14: Was eine Marke für den ganzen Stand nicht sah ---

  # Ein fremder Eintrag, der seine Nummer vor dem Laden bekam und erst danach festgeschrieben wird: Beim Laden gibt es
  # ihn für die Karte noch nicht. between läuft, während seine Transaktion offen ist.
  def late_entry(issue)
    entry = Journal.create!(journalized: Issue.find(issue.id), user: @dlopper, notes: 'Bitte nicht löschen')
    Journal.where(id: entry.id).delete_all
    yield
    row = entry.attributes.except('id')
    Journal.new(row).tap { |late| late.id = entry.id }.save!
    assert Journal.exists?(entry.id)
  end

  test 'löschen: Ein fremder Eintrag mit einer Nummer bis zur Marke, der erst nach dem Laden festgeschrieben wird, ist ein Konflikt' do
    issue = generate
    other = generate
    seen = nil
    late_entry(issue) do
      change_as(@dlopper, other, subject: 'Schon festgeschrieben, mit höherer Nummer')
      seen = card(age: false)
    end
    assert_operator Journal.where(journalized_id: issue.id).maximum(:id), :<, seen['journal_mark']
    assert_conflict(issue, seen)
  end

  test 'löschen: Auch wenn am selben Ticket schon ein Eintrag mit höherer Nummer stand, fällt der spätere auf' do
    issue = generate
    seen = nil
    late_entry(issue) do
      change_as(@jsmith, issue, subject: 'Von mir, mit höherer Nummer')
      seen = card(age: false)
    end
    assert_operator Journal.where(journalized_id: issue.id).minimum(:id), :<, row(seen, issue)['journal'].first
    assert_conflict(issue, seen)
  end

  test 'löschen: Ein eigener Eintrag, der beim Laden noch in den Stand kam, belegt keine spätere fremde Änderung' do
    issue = generate
    seen = nil
    change = method(:change_as)
    mine = @jsmith
    replacing(AttoWbs::TreeBuilder, :load_projects, lambda { |original|
      # Nach dem Lesen der Marke des Stands, vor dem Lesen der Tickets.
      change.call(mine, issue, description: 'Von mir, während des Ladens')
      original.call
    }) { seen = card }
    assert_operator Journal.where(journalized_id: issue.id).maximum(:id), :>, seen['journal_mark']
    assert_equal stamp(issue), row(seen, issue)['updated_on']
    Issue.where(id: issue.id).update_all(updated_on: 1.minute.from_now, lock_version: 40) # bewegt, ohne dass jemand im Verlauf steht
    assert_conflict(issue, seen)
  end

  def edit_note_as(user, issue, text)
    note = Journal.where(journalized_type: 'Issue', journalized_id: issue.id).where.not(notes: ['', nil]).last
    note.update!(notes: text, updated_by: user)
  end

  test 'löschen: Hat jemand seit dem Laden eine Notiz bearbeitet, ist das ein Konflikt – am Ticket und an einer Unteraufgabe' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    change_as(@jsmith, child, notes: 'Meine Notiz')
    seen = card
    travel_to(1.minute.from_now) { edit_note_as(@dlopper, child, 'Bitte nicht löschen') }
    assert_conflict(child, seen)
    assert_conflict(parent, seen, 'descendant_changed', ids: [child])
    # Wer neu geladen hat, hat die Bearbeitung vor sich.
    fresh = travel_to(2.minutes.from_now) { card(age: false) }
    assert_equal [@dlopper.id], Journal.where(id: row(fresh, child)['journal'].last.map(&:first)).pluck(:updated_by_id)
    travel_to(3.minutes.from_now) { edit_note_as(@dlopper, child, 'Wirklich nicht löschen') }
    assert_conflict(child, fresh)
    last = travel_to(4.minutes.from_now) { card(age: false) }
    assert_deleted(child, last)
  end

  test 'löschen: Eine vor Tagen bearbeitete Notiz ist gesehen; wird sie noch einmal bearbeitet, auch zum selben Text, ist das ein Konflikt' do
    issues = Array.new(3) { generate }
    issues.each { |issue| change_as(@dlopper, issue, notes: 'Eine Notiz') }
    travel_to(1.minute.from_now) { issues.each { |issue| edit_note_as(@dlopper, issue, 'Berichtigt') } }
    recent = travel_to(2.minutes.from_now) { card(age: false) }
    rested = travel_to(3.days.from_now) { card(age: false) }
    prints = ->(seen, issue) { row(seen, issue)['journal'].last }
    issues.each { |issue| assert_not_equal prints.call(recent, issue), prints.call(rested, issue) }
    travel_to(4.days.from_now) do
      # Frisch bearbeitet war sie nur beim Laden: Auch Tage später gilt sie als dieselbe.
      assert_deleted(issues[0], recent)
      assert_deleted(issues[1], rested)
      edit_note_as(@dlopper, issues[2], 'Bitte nicht löschen')
      edit_note_as(@dlopper, issues[2], 'Berichtigt')
      assert_conflict(issues[2], rested)
    end
  end

  test 'löschen: Eine selbst bearbeitete Notiz ist kein Konflikt' do
    issue = generate
    change_as(@dlopper, issue, notes: 'Eine Notiz')
    seen = card
    travel_to(1.minute.from_now) { edit_note_as(@jsmith, issue, 'Von mir berichtigt') }
    assert_deleted(issue, seen)
  end

  test 'löschen: Eine Notiz, die jemand in derselben Sekunde bearbeitet, in der die Karte lädt: davor ist sie gesehen, danach ein Konflikt' do
    freeze_time
    issue = generate
    change_as(@dlopper, issue, notes: 'Eine Notiz')
    edit_note_as(@dlopper, issue, 'Gerade eben bearbeitet')
    seen = card
    edit_note_as(@dlopper, issue, 'In derselben Sekunde noch einmal')
    result = JSON.parse(apply(delete(issue, seen)).first.to_json)
    assert_equal ['conflict', true], result.values_at('status', 'itself')
    # Mit dieser einen Antwort ist es entschieden.
    assert_deleted(issue, seen.merge('issues' => result['issues'], 'journal_mark' => result['mark']))
  end

  # Entscheidung: Ein neuer Beobachter ist kein Konflikt. Er ändert nichts am Ticket (kein Eintrag, kein Stempel, und
  # Redmine sagt nicht, wer ihn eingetragen hat), und Redmine trägt Beobachter von selbst ein, wenn ICH ein Ticket ändere
  # (die zugewiesene Person, siehe oben): Als Konflikt gälte dann jede eigene Änderung als fremde.
  test 'löschen: Ein Beobachter, der seit dem Laden dazukam, ist kein Konflikt' do
    issue = generate
    seen = card
    Watcher.create!(watchable: Issue.find(issue.id), user: @dlopper)
    assert_deleted(issue, seen)
  end

  test 'löschen: Nimmt jemand das Oberticket in ein anderes Projekt mit und in derselben Sekunde wieder zurück, ist das ein Konflikt' do
    top = generate
    issue = generate(parent_issue_id: top.id, category_id: 1)
    child = generate(parent_issue_id: issue.id)
    seen = card
    change_as(@dlopper, top, project_id: 5)
    change_as(@dlopper, top, project_id: 1)
    [top, issue, child].each { |item| Issue.where(id: item.id).update_all(updated_on: Time.iso8601(row(seen, item)['updated_on'])) }
    assert_equal [1, nil, row(seen, issue)['updated_on']], [issue.reload.project_id, issue.category_id, stamp(issue)]
    assert_conflict(issue, seen)
    change_as(@jsmith, issue, description: 'Von mir')
    change_as(@jsmith, child, description: 'Von mir')
    assert_conflict(issue, seen)
    # So auch der Auftrag des Bündels 1.1.2, das die Fassungen nicht kennt.
    old = delete(issue, seen)
    [issue, child].each { |item| Issue.where(id: item.id).update_all(updated_on: Time.iso8601(row(seen, item)['updated_on'])) }
    assert_equal %w[conflict changed], outcome(apply(old.merge(base: old[:base].except(:seen))).first)
  end

  test 'löschen: Ein fremder Projektwechsel zählt nur, wenn das Ticket damals schon unter dem Oberticket hing' do
    top = generate
    middle = generate
    issue = generate(parent_issue_id: middle.id)
    seen = card
    change_as(@dlopper, top, project_id: 5) # fremd, bevor mein Ast darunter hing
    result = apply(update(middle.id, { parent_id: nil, project_id: 1 }, { parent_id: top.id, project_id: 5 })).first
    assert_equal ['updated', 5], [result[:status], issue.reload.project_id], result.inspect
    assert_deleted(issue, seen)

    # Danach nimmt jemand das Oberticket noch einmal mit: Das trifft meinen Ast.
    issue = generate(project_id: 5, parent_issue_id: middle.id)
    seen = card
    middle_seen = row(seen, middle)
    apply(update(middle.id, { subject: middle_seen['subject'] }, { subject: 'Von mir' }))
    change_as(@dlopper, top, project_id: 1)
    change_as(@dlopper, top, project_id: 5)
    change_as(@jsmith, issue, description: 'Von mir')
    assert_equal 5, issue.reload.project_id
    assert_conflict(issue, seen)
  end

  # --- L-6 bis L-8 ---

  test 'löschen: Löst jemand die Beziehung, über die ein anderer das Ticket verschoben hat, bleibt die fremde Verschiebung ein Konflikt' do
    first = generate(start_date: Date.today, due_date: Date.today + 5)
    parent = generate
    child = generate(parent_issue_id: parent.id)
    relate_as(User.find(1), first, parent, IssueRelation::TYPE_PRECEDES)
    seen = card
    change_as(@dlopper, first, due_date: Date.today + 40)
    # Ich löse die Beziehung: mein Eintrag am Oberticket, der Vorgänger ist keiner mehr.
    as(@jsmith) do
      relation = IssueRelation.find_by(issue_from_id: first.id)
      relation.init_journals(@jsmith)
      relation.destroy
    end
    assert_empty IssueRelation.where(issue_to_id: parent.id)
    assert_conflict(child, seen)
    assert_equal 'conflict', apply(delete(parent, seen)).first[:status]
    # Hätte ich selbst verschoben und dann gelöst, erklärte mein Eintrag am früheren Vorgänger beides.
    Journal.where(journalized_type: 'Issue', journalized_id: first.id, user_id: @dlopper.id).update_all(user_id: @jsmith.id)
    Journal.where(journalized_type: 'Issue', journalized_id: parent.id, user_id: @dlopper.id).update_all(user_id: @jsmith.id)
    assert_deleted(parent, seen)
  end

  test 'löschen: Verschwindet der fremde Vorgänger samt Verlauf, verdeckt ein eigener anderer Vorgänger die Verschiebung nicht' do
    first = generate(start_date: Date.today, due_date: Date.today + 5)
    mine = generate(start_date: Date.today, due_date: Date.today + 1)
    parent = generate
    child = generate(parent_issue_id: parent.id)
    [first, mine].each { |item| relate_as(User.find(1), item, parent, IssueRelation::TYPE_PRECEDES) }
    seen = card
    change_as(@dlopper, first, due_date: Date.today + 40)
    change_as(@jsmith, mine, due_date: Date.today + 2) # verschiebt nichts: Der fremde Vorgänger endet später
    as(@dlopper) { Issue.find(first.id).destroy }
    assert_empty Journal.where(journalized_type: 'Issue', journalized_id: first.id)
    assert_conflict(child, seen)
    assert_equal 'conflict', apply(delete(parent, seen)).first[:status]
  end

  # Der Server steht in Mitteleuropa, und Redmine speichert dort Ortszeit.
  def in_berlin
    zone = ENV.fetch('TZ', nil)
    ENV['TZ'] = 'Europe/Berlin'
    yield
  ensure
    zone ? ENV['TZ'] = zone : ENV.delete('TZ')
  end

  test 'löschen: Notizen in der doppelten Stunde am Ende der Sommerzeit – eine spätere Bearbeitung fällt auf, eine unveränderte nicht' do
    in_berlin do
      issue = generate
      change_as(@dlopper, issue, notes: 'Notiz')
      note = Journal.where(journalized_type: 'Issue', journalized_id: issue.id).last
      note.update_columns(updated_by_id: @dlopper.id, updated_on: Time.utc(2026, 10, 25, 0, 50)) # 02:50 MESZ
      seen = card
      assert_deleted_in_trial(issue, seen)
      note.update_columns(notes: 'Bitte nicht löschen', updated_on: Time.utc(2026, 10, 25, 1, 10)) # 02:10 MEZ, 20 Minuten später
      assert_conflict(issue, seen)
      assert_deleted(issue, card)
    end
  end

  # Welche der beiden Stunden gemeint ist, liest die Verbindung zur Datenbank einmal so und einmal so.
  test 'löschen: Ein Stempel aus der doppelten Stunde gilt als derselbe, auch wenn er sich eine Stunde anders liest – sonst nicht' do
    in_berlin do
      issue = generate
      seen = card
      # Mit einem Hash zählte update_all auch die Fassung weiter.
      hour = ->(time) { Issue.where(id: issue.id).update_all(['updated_on = ?', time]) && row(seen, issue).store('updated_on', (time + 3600).utc.iso8601) }
      hour.call(Time.utc(2026, 10, 25, 2, 50)) # 03:50 MEZ gibt es nur einmal
      assert_conflict(issue, seen)
      hour.call(Time.utc(2026, 10, 25, 0, 50))
      assert_deleted(issue, seen)
    end
  end

  test 'löschen: Gibt es keine Standardpriorität und erledige ich alle Unteraufgaben, bleibt die hochgerechnete Priorität stehen – kein Konflikt' do
    IssuePriority.update_all(is_default: false)
    parent = generate(priority_id: 4)
    child = generate(parent_issue_id: parent.id, priority_id: 4)
    seen = card
    change_as(@jsmith, child, priority_id: 7)
    change_as(@jsmith, child, status_id: 5)
    assert_equal 7, Issue.find(parent.id).priority_id
    assert_deleted(parent, seen)
  end

  test 'Tempo: Die Suche nach den Ursachen verschobener Termine wächst mit der Kette, nicht mit dem Quadrat' do
    first = generate
    kids = Array.new(40) { generate(parent_issue_id: first.id, start_date: Date.today, due_date: Date.today + 5) }
    parent = generate
    leaves = Array.new(40) { generate(parent_issue_id: parent.id) }
    relate_as(@jsmith, first, parent, IssueRelation::TYPE_PRECEDES)
    steps = 0
    replacing(AttoWbs::DateCauses, :steps, ->(original, state) { steps += 1; original.call(state) }) do
      causes = AttoWbs::DateCauses.new(leaves.map(&:id), Journal.all, ->(user_id) { user_id == @jsmith.id })
      assert(leaves.all? { |leaf| causes.own?(leaf.id) })
    end
    assert_operator steps, :<, 6 * (kids.size + leaves.size)
  end

  # --- Was der Stand und der Auftrag tragen müssen ---

  test 'löschen: Fehlt die gesehene Zeile einer Unteraufgabe oder ein Wert darin, ist das ein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    order = delete(parent, seen)
    rows = order[:base][:seen][:rows]
    # Gar keine Zeile, eine leere, eine Marke, die keine ist
    [rows.except(child.id), rows.merge(child.id => []), rows.merge(child.id => -1)].each do |given|
      Issue.where(id: child.id).update_all(updated_on: 2.hours.ago) if given[child.id] == -1 # dann gilt nur der Stempel
      result = apply(order.deep_merge(base: { seen: { fields: FIELDS } }).tap { |sent| sent[:base][:seen][:rows] = given }).first
      assert_equal ['conflict', 'descendant_changed', [child.id]], [*outcome(result), result[:changed]], given.inspect
    end
    assert_equal %w[conflict changed], outcome(apply(order.deep_merge(base: { seen: { rows: { parent.id => [] } } })).first)
    short = { fields: FIELDS - ['subject'], rows: rows.transform_values { |values| values.values_at(0, 1, *(3...FIELDS.size)) } }
    assert_equal %w[conflict changed], outcome(apply(order.deep_merge(base: { seen: short })).first)
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  test 'löschen: Ein unbrauchbar aufgebauter gesehener Stand ist ein ungültiger Auftrag' do
    issue = generate
    seen = card
    order = delete(issue, seen)
    [[], 'x', {}, { fields: FIELDS }, { fields: 'subject', rows: {} }, { fields: FIELDS, rows: [] }, { fields: FIELDS, rows: { issue.id => 'x' } }].each do |state|
      result = apply(order.merge(base: order[:base].merge(seen: state))).first
      assert_equal ['rejected', [I18n.t('atto_wbs.errors.invalid_change')]], result.values_at(:status, :errors), state.inspect
    end
    assert Issue.exists?(issue.id)
  end

  test 'löschen: Eine Marke je Ticket, die unbrauchbar ist, wird zum Konflikt' do
    issue = generate
    seen = card
    [nil, 5, [], [1], ['1', 0], [0, -1], [2**70, 0], [0, 0, 'gestern'], [0, 0, ['gestern']]].each do |journal|
      changed = seen.deep_dup
      row(changed, issue)['journal'] = journal
      assert_conflict(issue, changed, message: journal.inspect)
    end
    assert_deleted(issue, seen)
  end

  # --- Punkt 10: erst die Absage, dann die Frage ---

  # Entscheidung: Darf die Person nicht löschen, erfährt sie das – auch wenn jemand das Ticket inzwischen geändert hat.
  # „Trotzdem löschen?“ zu fragen, hieße eine Entscheidung verlangen, die danach doch abgelehnt wird.
  test 'löschen: Fehlt das Recht und hat jemand das Ticket geändert, sagt die Antwort, dass das Recht fehlt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    change_as(@dlopper, parent, subject: 'Fremd')
    Role.find(1).remove_permission!(:delete_issues)
    @jsmith.reload
    result = apply(delete(parent, seen)).first
    assert_equal ['rejected', [I18n.t('atto_wbs.errors.not_allowed_delete')]], result.values_at(:status, :errors)
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  # Löschen darf jsmith nur noch Tickets mit Tracker 1.
  def only_tracker_one
    Role.find(1).set_permission_trackers(:delete_issues, [1]).save!
    @jsmith = User.find(2)
  end

  test 'löschen: Darf die Person eine Unteraufgabe nicht löschen oder ist Zeit gebucht, kommt auch das vor der Frage nach dem Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id, tracker_id: 2)
    seen = card
    change_as(@dlopper, child, subject: 'Fremd')
    only_tracker_one
    result = apply(delete(parent, seen)).first
    assert_equal ['rejected', [I18n.t('atto_wbs.errors.not_allowed_delete_descendant', id: child.id)]], result.values_at(:status, :errors)

    booked = generate
    seen = card
    change_as(@dlopper, booked, subject: 'Fremd')
    TimeEntry.generate!(issue: Issue.find(booked.id), user: @dlopper, author: @dlopper, hours: 1, project: @project)
    result = apply(delete(booked, seen)).first
    assert_equal ['rejected', [I18n.t('atto_wbs.errors.has_time_entries')]], result.values_at(:status, :errors)
  end

  # Setzt das Oberticket zurück, als stünde nichts von der neuen Unteraufgabe in seinem Verlauf (wer sie anlegte, sah es nicht).
  def unnoticed(parent, seen)
    Journal.where(journalized_type: 'Issue', journalized_id: parent.id).where('id > ?', seen['journal_mark']).delete_all
    was = row(seen, parent)
    Issue.where(id: parent.id).update_all(lock_version: was['lock_version'], updated_on: Time.iso8601(was['updated_on']),
                                          start_date: was['start_date'], due_date: was['due_date'], priority_id: was['priority_id'])
  end

  test 'löschen: Unteraufgaben, die die Person nicht sehen darf, nennt keine Antwort – auch dann nicht, wenn der Auftrag ihre Nummer nennt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    order = delete(parent, seen)
    Issue.where(id: child.id).update_all(is_private: true, author_id: 1, assigned_to_id: nil)
    Role.find(1).update!(issues_visibility: 'default')
    @jsmith = User.find(2)
    assert_not Issue.find(child.id).visible?(@jsmith)
    result = apply(order).first
    assert_equal ['rejected', [I18n.t('atto_wbs.errors.hidden_descendants')]], result.values_at(:status, :errors)
    # So auch die Aufträge älterer Bündel: ein Konflikt wie früher, ohne Nummer.
    old = order.merge(base: order[:base].except(:seen, :leaving))
    assert_equal({ key: "i#{parent.id}", status: 'conflict', reason: 'descendants' }, apply(old).first)
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  # --- Unteraufgaben, die die Karte nicht kennt (L-5) ---

  test 'löschen: Eine Unteraufgabe, über deren Löschen niemand entschieden hat, nennt der Konflikt mit ihrer Zeile – und mit der gilt dann das „trotzdem“' do
    parent = generate
    closed = generate(parent_issue_id: parent.id, status_id: 5, subject: 'Längst erledigt')
    full = card
    # Über der Ladegrenze lädt die Karte keine erledigten Tickets.
    seen = full.merge('issues' => full['issues'].reject { |item| item['id'] == closed.id })
    result = JSON.parse(apply(delete(parent, seen)).first.to_json)
    assert_equal ['conflict', 'descendants', [closed.id]], result.values_at('status', 'reason', 'unseen')
    assert_equal row(full, closed).except('spent_hours', 'blocked_by'), result['issues'].first
    assert_operator result['mark'], :>=, Journal.maximum(:id).to_i

    again = seen.merge('issues' => seen['issues'] + result['issues'], 'journal_mark' => result['mark'])
    change_as(@dlopper, closed, notes: 'Doch noch gebraucht')
    assert_conflict(parent, again, 'descendant_changed', ids: [closed])
    last = JSON.parse(apply(delete(parent, again)).first.to_json)
    assert_deleted(parent, seen.merge('issues' => seen['issues'] + last['issues'], 'journal_mark' => last['mark']))
  end

  # Die Antwort auf „Trotzdem löschen“: Es gilt der Stand, den der Konflikt nannte (overlay.js, resolveMine).
  def agreed(seen, result)
    named = result['issues'].index_by { |item| item['id'] }
    rows = seen['issues'].reject { |item| named.key?(item['id']) || result['gone'].include?(item['id']) }
    seen.merge('issues' => rows + named.values)
  end

  # … und die Marke des Konflikts steht nur an dem, was er nannte.
  def delete_agreed(issue, seen, result)
    order = JSON.parse(delete(issue, agreed(seen, result)).to_json)
    result['issues'].each { |item| order['base']['seen']['rows'][item['id'].to_s][-1] = result['mark'] }
    apply(order).first
  end

  test 'löschen: Zieht jemand eine Unteraufgabe heraus, nennt der Konflikt sie – und ist mit einer Antwort entschieden' do
    # Wer das Oberticket sieht, hinterlässt dort eine Spur; sonst steht es nur an der Unteraufgabe.
    [false, true].each do |unnoticed|
      parent = generate
      child, other = Array.new(2) { generate(parent_issue_id: parent.id) }
      seen = card
      change_as(@dlopper, child, parent_issue_id: nil)
      unnoticed(parent, seen) if unnoticed
      result = JSON.parse(apply(delete(parent, seen)).first.to_json)
      assert_equal ['conflict', unnoticed ? 'gone' : 'changed', !unnoticed, [child.id]], result.values_at('status', 'reason', 'itself', 'gone')
      assert_equal 'deleted', delete_agreed(parent, seen, result)[:status]
      assert_equal [child.id], Issue.where(id: [parent.id, child.id, other.id]).ids
    end
  end

  test 'löschen: Habe ich selbst eine Unteraufgabe herausgezogen (zweiter Tab), ist das kein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    change_as(@jsmith, child, parent_issue_id: nil)
    assert_deleted(parent, seen)
    assert Issue.exists?(child.id)
  end

  test 'löschen: Kennt der Entwurf nur Marken oder Stempel (1.1.2, 1.1.1), nennt der Konflikt trotzdem alles auf einmal und ist mit einer Antwort entschieden' do
    ['nur Marken', 'nur Stempel'].each do |known|
      parent = generate
      first, second = Array.new(2) { generate(parent_issue_id: parent.id) }
      seen = card
      order = JSON.parse(delete(parent, seen).to_json)
      rows = order['base']['seen']['rows']
      rows.each_key { |id| rows[id] = known == 'nur Marken' ? seen['journal_mark'] : nil }
      order['base']['mark'] = nil if known == 'nur Stempel'
      Issue.transaction(requires_new: true) do
        assert_equal 'deleted', apply(order).first[:status], known
        raise ActiveRecord::Rollback
      end
      relate_as(@dlopper, first, generate) # bewegt den Stempel nicht
      change_as(@dlopper, parent, subject: 'Fremd')
      late = as(@dlopper) { generate(parent_issue_id: second.id, author: @dlopper) }
      result = JSON.parse(apply(order).first.to_json)
      assert_equal ['conflict', true, [first.id, second.id], [late.id]], result.values_at('status', 'itself', 'changed', 'unseen'), known
      base = order['base']
      result['issues'].each do |item|
        rows[item['id'].to_s] = item.merge('mark' => result['mark']).values_at(*FIELDS)
        item['id'] == parent.id ? base['updated_on'] = item['updated_on'] : base['stamps'][item['id'].to_s] = item['updated_on']
      end
      base.merge!('mark' => result['mark'], 'descendants' => [first.id, second.id, late.id])
      assert_equal 'deleted', apply(order).first[:status], known
    end
  end

  test 'löschen: Nach einem „trotzdem“ zählt ein älterer fremder Projektwechsel nicht noch einmal, wenn ich selbst weiterarbeite' do
    top = generate(project_id: 5)
    parent = generate(project_id: 5, parent_issue_id: top.id)
    child, calm = Array.new(2) { generate(project_id: 5, parent_issue_id: parent.id) }
    seen = card
    User.find(1).tap { |admin| change_as(admin, top, project_id: 1) } # nimmt alle mit
    result = JSON.parse(apply(delete(parent, seen)).first.to_json)
    assert_equal ['conflict', [child.id, calm.id]], result.values_at('status', 'changed')
    change_as(@jsmith, child, due_date: Date.today + 9)
    assert_equal 'deleted', delete_agreed(parent, seen, result)[:status]
  end

  # Redmine liest seine Einstellungen über Setting.name; Setting['name'] führt der Zwischenspeicher getrennt.
  test 'löschen: Ob Redmine hochrechnet, sagt die Einstellung von jetzt' do
    parent = generate(priority_id: 4)
    child = generate(parent_issue_id: parent.id, priority_id: 4)
    %w[derived independent derived].each do |value|
      with_settings 'parent_issue_priority' => 'independent' do
        Setting['parent_issue_priority'] # im Zwischenspeicher
        Setting.parent_issue_priority = value
        check = AttoWbs::SeenCheck.new(@jsmith, Issue.find(parent.id), [Issue.find(child.id)], JSON.parse(delete(parent, card).to_json)['base'])
        assert_equal value == 'derived', check.send(:derived?, 'priority_id'), value
      end
    end
  end

  test 'löschen: Ist jede Unteraufgabe entweder entschieden oder zieht weg, gibt es nichts zu fragen; eine dritte nennt der Konflikt auch daneben' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    below = generate(parent_issue_id: child.id)
    seen = card
    assert_equal 'skipped', apply(delete(parent, seen, leaving: [child])).first[:status]
    late = as(User.find(1)) { generate(parent_issue_id: parent.id) }
    unnoticed(parent, seen)
    assert_conflict(parent, seen, 'descendants', ids: [late], leaving: [child])
    # Unter dem, was wegzieht, hängt es mit ihm.
    Issue.find(late.id).destroy
    as(User.find(1)) { generate(parent_issue_id: below.id) }
    unnoticed(parent, seen)
    assert_equal ['skipped', 'child_stays', [child.id]], apply(delete(parent, seen, leaving: [child])).first.values_at(:status, :reason, :ids)
  end

  # --- Punkt 16: Eine Unteraufgabe, die wegziehen soll, hängt noch darunter ---

  test 'löschen: Hängt eine Unteraufgabe noch darunter, die vorher wegziehen soll, wird das Löschen zurückgehalten – kein Konflikt, nichts gelöscht' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    below = generate(parent_issue_id: child.id)
    other = generate(parent_issue_id: parent.id)
    seen = card
    result = apply(delete(parent, seen, leaving: [child])).first
    assert_equal ['skipped', 'child_stays', [child.id]], result.values_at(:status, :reason, :ids)
    # Ihr Umzug im selben Stapel ist strittig: EIN Konflikt, am umgezogenen Ticket.
    results = apply(update(child.id, { subject: 'Anders gesehen', parent_id: parent.id }, { subject: 'Meiner', parent_id: nil }),
                    delete(parent, seen, leaving: [child]))
    assert_equal [['conflict'], %w[skipped child_stays]], (results.map { |item| outcome(item) })
    assert_equal 4, Issue.where(id: [parent.id, child.id, below.id, other.id]).count
    # Gelingt er, wird das Oberticket gelöscht.
    results = apply(update(child.id, { parent_id: parent.id }, { parent_id: nil }), delete(parent, seen, leaving: [child]))
    assert_equal [['updated'], ['deleted']], (results.map { |item| outcome(item) })
    assert_equal [child.id, below.id].sort, Issue.where(id: [parent.id, child.id, below.id, other.id]).pluck(:id).sort
  end

  # --- Aufträge älterer Bündel: erst der Konflikt, dann die Absage (L-4) ---

  # Nach einer Absage nimmt das Bündel 1.1.2 (und 1.1.1) den neuen Stand als den gesehenen und löscht beim nächsten Mal
  # mit ihm: Eine fremde Änderung, von der es nichts erfuhr, wäre verloren.
  test 'löschen: Ein Auftrag ohne gesehene Zeilen erfährt zuerst von der fremden Änderung, dann erst von der gebuchten Zeit' do
    { 'am Ticket' => 'changed', 'an der Unteraufgabe' => 'descendant_changed' }.each do |where, reason|
      parent = generate
      child = generate(parent_issue_id: parent.id)
      seen = card
      target = where == 'am Ticket' ? parent : child
      change_as(@dlopper, target, subject: 'Fremd')
      TimeEntry.generate!(issue: Issue.find(target.id), user: @dlopper, author: @dlopper, hours: 1, project: @project)
      order = delete(parent, seen)
      assert_equal 'rejected', apply(order).first[:status], where
      old = order.merge(base: order[:base].except(:seen, :leaving))
      assert_equal ['conflict', reason], outcome(apply(old).first), where
      assert_equal ['conflict', reason], outcome(apply(outdated(order)).first), where
      # Ohne fremde Änderung bleibt es bei der Absage.
      fresh = delete(parent, card)
      assert_equal 'rejected', apply(fresh.merge(base: fresh[:base].except(:seen, :leaving))).first[:status], where
    end
  end

  # --- Punkt 17: Ein Browser-Tab mit dem Bündel vor der Verlaufsmarke (bis 1.1.1) ---

  def outdated(order)
    order.merge(base: order[:base].slice(:updated_on, :descendants, :stamps))
  end

  test 'löschen: Ein älteres Bündel erfährt nach nur eigenen Änderungen, dass seine Seite neu geladen werden muss' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = card
    change_as(@jsmith, child, due_date: Date.today + 9)
    [[parent, 'am Oberticket'], [child, 'am Ticket selbst']].each do |issue, name|
      result = apply(outdated(delete(issue, seen))).first
      assert_equal ['rejected', [I18n.t('atto_wbs.errors.outdated_page')]], result.values_at(:status, :errors), name
      assert Issue.exists?(issue.id)
    end
    # Trägt alles noch den Stempel, den es sah, löscht es wie bisher.
    assert_equal ['deleted'], outcome(apply(outdated(delete(parent, card))).first)
  end

  test 'löschen: Ein älteres Bündel bekommt weiter den Konflikt, wenn eine fremde Änderung im Spiel ist oder sein kann' do
    changes = {
      'fremd am Ticket' => ->(parent, _) { change_as(@dlopper, parent, subject: 'Fremd') },
      'fremd an der Unteraufgabe' => ->(_, child) { change_as(@dlopper, child, subject: 'Fremd') },
      'ohne Verlaufseintrag' => ->(parent, _) { Issue.where(id: parent.id).update_all(updated_on: Time.now) }
    }
    changes.each do |name, foreign|
      parent = generate
      child = generate(parent_issue_id: parent.id)
      seen = card
      foreign.call(parent, child)
      result = apply(outdated(delete(parent, seen))).first
      assert_equal 'conflict', result[:status], name
      next if name == 'ohne Verlaufseintrag'

      # Eine eigene Änderung daneben ändert daran nichts: Nach einer Absage löschte das ältere Bündel beim nächsten
      # Speichern mit dem Stand von jetzt – und die fremde Änderung hätte die Person nie gesehen.
      change_as(@jsmith, child, description: 'Von mir')
      assert_equal 'conflict', apply(outdated(delete(parent, seen))).first[:status], name
    end
  end
end
