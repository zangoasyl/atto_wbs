# frozen_string_literal: true

require File.expand_path('../delete_test_helper', __dir__)

# Löschen: Wer das Ticket seit dem Stand geändert hat, den die Person vor sich hatte, entscheidet der Verlauf –
# nach der Verlaufsmarke dieses Stands (der höchsten Nummer eines Verlaufseintrags, als er entstand), nicht nach
# der Uhr. Jeder Eintrag eines anderen über der Marke ist ein Konflikt; eigene frühere Änderungen (eine frühere
# Portion desselben Speicherns, ein zweiter Tab, ein Speichern, dessen Antwort verloren ging) sind keiner.
# Ohne Marke (älteres Bündel, älterer Entwurf) gilt nur der gleiche Stempel.
#
# Die Aufträge hier sind die des Bündels 1.1.2: eine Marke für den ganzen Stand, keine gesehenen Werte. Wie die
# Karte seit 1.1.3 löscht, steht in change_applier_seen_test.rb.
class AttoWbsChangeApplierDeleteTest < ActiveSupport::TestCase
  include AttoWbsDeleteTestHelper

  # seen: der Stand, den die Person vor sich hatte (siehe #load). more: was der Auftrag anders nennt.
  def delete(issue, seen, descendants: [], **more)
    base = { updated_on: seen[:stamps][issue.id], descendants: descendants.map(&:id),
             stamps: descendants.to_h { |d| [d.id, seen[:stamps][d.id]] }, mark: seen[:mark], project_id: seen[:projects][issue.id] }
    { op: 'delete', id: issue.id, base: base.merge(more) }
  end

  # Wie ein Bündel vor der Verlaufsmarke: nur die Stempel.
  def delete_unmarked(issue, seen, descendants: [])
    change = delete(issue, seen, descendants: descendants)
    change.merge(base: change[:base].except(:mark, :project_id))
  end

  # Die Karte lädt: Sie hat danach Stempel und Projekt dieser Tickets vor sich und die Verlaufsmarke des Stands.
  # age: Die Tickets tragen einen Stand von vor einer Stunde – jede spätere Änderung bewegt den Stempel sicher.
  def load(*issues, age: true)
    ids = issues.map(&:id)
    Issue.where(id: ids).update_all(updated_on: 1.hour.ago) if age
    mark = Journal.maximum(:id).to_i
    rows = Issue.where(id: ids).pluck(:id, :updated_on, :project_id)
    { mark: mark, stamps: rows.to_h { |id, at, _| [id, at.utc.iso8601] }, projects: rows.to_h { |id, _, project| [id, project] } }
  end

  # Setzt den Stempel zurück auf den gesehenen: als wäre das Letzte noch in derselben Sekunde geschehen.
  def same_second(issue, seen)
    Issue.where(id: issue.id).update_all(updated_on: Time.iso8601(seen[:stamps][issue.id]))
  end

  # Wer seit dem Laden (über der Marke) im Verlauf des Tickets steht.
  def journal_users(issue, seen)
    Journal.where(journalized_type: 'Issue', journalized_id: issue.id).where('id > ?', seen[:mark]).order(:id).pluck(:user_id)
  end

  # --- Annahmen über Redmine, auf denen die Regel beruht ---

  test 'Redmine: Verlässt eine Unteraufgabe ihr Oberticket, bekommt das Oberticket einen Verlaufseintrag der handelnden Person' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    assert_equal ['updated'], apply(update(child.id, { parent_id: parent.id }, { parent_id: nil })).map { |r| r[:status] }
    assert_not_equal seen[:stamps][parent.id], stamp(parent)
    assert_equal [@jsmith.id], journal_users(parent, seen)
  end

  test 'Redmine: Rechnet ein Oberticket Termine aus einer Unteraufgabe hoch, bewegt das seinen Stempel ohne Verlaufseintrag' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@dlopper, child, due_date: Date.today + 30)
    assert_equal Date.today + 30, parent.reload.due_date
    assert_not_equal seen[:stamps][parent.id], stamp(parent)
    assert_empty journal_users(parent, seen)
    assert_equal [@dlopper.id], journal_users(child, seen)
  end

  test 'Redmine: Wechselt ein Oberticket das Projekt, wandert die Unteraufgabe mit – ihr Stempel bewegt sich ohne Verlaufseintrag' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@dlopper, parent, project_id: 5)
    assert_equal 5, child.reload.project_id
    assert_not_equal seen[:stamps][child.id], stamp(child)
    assert_empty journal_users(child, seen)
    assert_equal [@dlopper.id], journal_users(parent, seen)
  end

  test 'Redmine: Eine neue Beziehung und ein Kommentar stehen im Verlauf; die Beziehung bewegt den Stempel des Tickets nicht' do
    issue = generate
    other = generate
    seen = load(issue, other)
    relate_as(@dlopper, issue, other)
    assert_equal seen[:stamps][issue.id], stamp(issue)
    assert_equal [@dlopper.id], journal_users(issue, seen)
    change_as(@dlopper, other, notes: 'Nur ein Kommentar')
    assert_not_equal seen[:stamps][other.id], stamp(other)
    assert_equal [@dlopper.id, @dlopper.id], journal_users(other, seen)
  end

  test 'Redmine: Verlaufseinträge tragen aufsteigende Nummern – was nach dem Laden entsteht, liegt über der Marke' do
    issue = generate
    change_as(@dlopper, issue, subject: 'Vor dem Laden')
    seen = load(issue)
    assert_empty journal_users(issue, seen)
    change_as(@dlopper, issue, subject: 'Nach dem Laden')
    assert_equal [@dlopper.id], journal_users(issue, seen)
  end

  # --- Eigene frühere Änderungen sind kein Konflikt ---

  test 'löschen: Eine eigene frühere Änderung am Ticket ist kein Konflikt (zweiter Tab, verlorene Antwort)' do
    issue = generate
    seen = load(issue)
    change_as(@jsmith, issue, subject: 'Von mir, woanders')
    assert_equal ['deleted'], outcome(apply(delete(issue, seen)).first)
    assert_not Issue.exists?(issue.id)
  end

  test 'löschen: Eine frühere Portion hat eine Unteraufgabe herausgezogen – das Oberticket wird mit dem gesehenen Stand gelöscht' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    assert_equal 'updated', apply(update(child.id, { parent_id: parent.id }, { parent_id: nil })).first[:status]
    assert_equal ['deleted'], outcome(apply(delete(parent, seen)).first)
    assert_not Issue.exists?(parent.id)
    assert Issue.exists?(child.id)
  end

  test 'löschen: Eine eigene frühere Änderung an einer Unteraufgabe ist kein Konflikt, auch wenn sie das Oberticket ohne Verlaufseintrag berührt hat' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    grandchild = generate(parent_issue_id: child.id)
    seen = load(parent, child, grandchild)
    assert_equal 'updated', apply(update(grandchild.id, { due_date: nil }, { due_date: (Date.today + 30).iso8601 })).first[:status]
    assert_not_equal seen[:stamps][parent.id], stamp(parent)
    assert_equal ['deleted'], outcome(apply(delete(parent, seen, descendants: [child, grandchild])).first)
    assert_empty Issue.where(id: [parent.id, child.id, grandchild.id])
  end

  test 'löschen: Habe ich das Oberticket selbst in ein anderes Projekt verschoben, ist die mitgewanderte Unteraufgabe kein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    below = generate(parent_issue_id: child.id)
    seen = load(parent, child, below)
    result = apply(update(parent.id, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 5 })).first
    assert_equal 'updated', result[:status], result.inspect
    assert_equal [5, 5], [child.reload.project_id, below.reload.project_id]
    assert_equal 1, seen[:projects][child.id]
    assert_equal ['deleted'], outcome(apply(delete(child, seen, descendants: [below])).first)
    assert_empty Issue.where(id: [child.id, below.id])
  end

  test 'löschen: Was vor dem Laden im Verlauf stand, ist keine Änderung seither – wie spät der Eintrag auch geschrieben wurde' do
    issue = generate
    other = generate
    change_as(@dlopper, issue, subject: 'Von jemand anderem, vor dem Laden')
    relate_as(@dlopper, issue, other)
    seen = load(issue, other)
    # Redmine schreibt den Eintrag nach dem Stempel; hier liegt er sogar weit dahinter.
    Journal.where(journalized_type: 'Issue', journalized_id: issue.id).update_all(created_on: 1.minute.from_now)
    change_as(@jsmith, issue, description: 'Von mir, im zweiten Tab')
    assert_not_equal seen[:stamps][issue.id], stamp(issue)
    assert_equal ['deleted'], outcome(apply(delete(issue, seen)).first)
  end

  # --- Fremde Änderungen bleiben ein Konflikt ---

  test 'löschen: Eine fremde Änderung am Ticket ist ein Konflikt' do
    issue = generate
    seen = load(issue)
    change_as(@dlopper, issue, subject: 'Von jemand anderem')
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)
    assert Issue.exists?(issue.id)
  end

  test 'löschen: Eine fremde Änderung bleibt ein Konflikt, auch wenn ich davor oder danach selbst geändert habe' do
    [[@jsmith, @dlopper], [@dlopper, @jsmith]].each do |first, second|
      issue = generate
      seen = load(issue)
      change_as(first, issue, subject: 'Erst')
      change_as(second, issue, subject: 'Dann')
      assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)
      assert Issue.exists?(issue.id)
    end
  end

  test 'löschen: Eine fremde Änderung während meiner Portionen ist ein Konflikt, obwohl eine eigene Portion das Ticket auch berührt hat' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    assert_equal 'updated', apply(update(child.id, { parent_id: parent.id }, { parent_id: nil })).first[:status]
    change_as(@dlopper, parent, subject: 'Inzwischen von jemand anderem')
    assert_equal %w[conflict changed], outcome(apply(delete(parent, seen)).first)
    assert Issue.exists?(parent.id)
  end

  test 'löschen: Eine fremde Änderung an einer mitgelöschten Unteraufgabe ist ein Konflikt, auch nach einer eigenen' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@jsmith, child, subject: 'Von mir')
    change_as(@dlopper, child, subject: 'Von jemand anderem')
    result = apply(delete(parent, seen, descendants: [child])).first
    assert_equal %w[conflict descendant_changed], outcome(result)
    assert_equal [child.id], result[:ids]
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  test 'löschen: Hat jemand anderes eine Unteraufgabe herausgezogen, ist das ein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@dlopper, child, parent_issue_id: nil)
    assert_equal %w[conflict changed], outcome(apply(delete(parent, seen, descendants: [child])).first)
    assert Issue.exists?(parent.id)
  end

  test 'löschen: Hat jemand anderes das Oberticket in ein anderes Projekt verschoben, ist die mitgewanderte Unteraufgabe ein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    below = generate(parent_issue_id: child.id)
    seen = load(parent, child, below)
    change_as(@dlopper, parent, project_id: 5)
    assert_equal %w[conflict changed], outcome(apply(delete(child, seen, descendants: [below])).first)
    # Auch dann, wenn ich an dem Ast selbst etwas geändert habe.
    change_as(@jsmith, below, subject: 'Von mir')
    assert_equal %w[conflict changed], outcome(apply(delete(child, seen, descendants: [below])).first)
    assert_equal 2, Issue.where(id: [child.id, below.id]).count
  end

  test 'löschen: Bewegt sich der Stempel, ohne dass jemand im Verlauf steht, bleibt es ein Konflikt' do
    issue = generate
    seen = load(issue)
    Issue.find(issue.id).update!(subject: 'Ohne Verlaufseintrag geändert')
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)
    assert Issue.exists?(issue.id)
  end

  test 'löschen: Ein unbrauchbarer Stempel ist ein Konflikt, kein Fehler' do
    issue = generate
    seen = load(issue)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, updated_on: 'gestern')).first)
    assert_equal %w[conflict changed], outcome(apply(delete_unmarked(issue, seen).deep_merge(base: { updated_on: 'gestern' })).first)
    assert Issue.exists?(issue.id)
  end

  # --- Die Marke zählt, nicht die Uhr (Befund J-W1) ---

  test 'löschen: Eine fremde Änderung Augenblicke nach dem Laden ist ein Konflikt – auch in der Sekunde nach dem gesehenen Stempel und nach einer eigenen Änderung' do
    issue = generate
    change_as(@dlopper, issue, subject: 'Letzte Änderung vor dem Laden')
    seen = load(issue, age: false)
    change_as(@dlopper, issue, subject: 'Fremd, gleich nach dem Laden')
    change_as(@jsmith, issue, description: 'Von mir, danach')
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)
    assert_equal 'Fremd, gleich nach dem Laden', Issue.find(issue.id).subject

    # Dasselbe mit gestellter Uhr: Der Eintrag zum gesehenen Stand liegt 0,15 s nach dessen Stempel, die fremde
    # Änderung 1,3 s danach – nach der früheren Zeitregel der erste Eintrag der Folgesekunde und darum übersehen.
    late = generate
    change_as(@dlopper, late, subject: 'Vor dem Laden')
    base = 1.hour.ago.change(usec: 0)
    Issue.where(id: late.id).update_all(updated_on: base + 0.1)
    Journal.where(journalized_type: 'Issue', journalized_id: late.id).update_all(created_on: base + 0.15)
    seen = load(late, age: false)
    change_as(@dlopper, late, subject: 'Fremd, 1,3 s nach dem gesehenen Stand')
    Journal.where(journalized_type: 'Issue', journalized_id: late.id).order(:id).last.update_columns(created_on: base + 1.35)
    Issue.where(id: late.id).update_all(updated_on: base + 1.3)
    change_as(@jsmith, late, description: 'Von mir, danach')
    assert_equal %w[conflict changed], outcome(apply(delete(late, seen)).first)
    assert Issue.exists?(late.id)
  end

  test 'löschen: Eine fremde Änderung in derselben Sekunde wie der gesehene Stempel ist ein Konflikt – mit und ohne eigene Änderung danach' do
    issue = generate
    seen = load(issue)
    change_as(@dlopper, issue, subject: 'Fremd, in derselben Sekunde')
    same_second(issue, seen)
    assert_equal seen[:stamps][issue.id], stamp(issue)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)
    change_as(@jsmith, issue, description: 'Von mir, danach')
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)

    # Ebenso an einer Unteraufgabe, die mitgelöscht würde.
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@dlopper, child, subject: 'Fremd, in derselben Sekunde')
    [parent, child].each { |item| same_second(item, seen) }
    result = apply(delete(parent, seen, descendants: [child])).first
    assert_equal %w[conflict descendant_changed], outcome(result)
    assert_equal [child.id], result[:ids]
    assert_equal 3, Issue.where(id: [issue.id, parent.id, child.id]).count
  end

  test 'löschen: Auch ein bloßer Kommentar und eine neue Beziehung eines anderen sind ein Konflikt' do
    noted = generate
    seen = load(noted)
    change_as(@dlopper, noted, notes: 'Bitte nicht löschen, wird noch gebraucht')
    assert_equal %w[conflict changed], outcome(apply(delete(noted, seen)).first)

    # Die Beziehung bewegt den Stempel nicht.
    related = generate
    other = generate
    seen = load(related, other)
    relate_as(@dlopper, related, other)
    assert_equal seen[:stamps][related.id], stamp(related)
    assert_equal %w[conflict changed], outcome(apply(delete(related, seen)).first)
    change_as(@jsmith, related, description: 'Von mir, danach')
    assert_equal %w[conflict changed], outcome(apply(delete(related, seen)).first)
    assert_equal 2, Issue.where(id: [noted.id, related.id]).count
  end

  test 'löschen: Ein eigener Eintrag von vor dem Laden belegt keine spätere Bewegung – wie spät er auch geschrieben wurde' do
    issue = generate
    change_as(@jsmith, issue, subject: 'Von mir, vor dem Laden')
    base = 1.hour.ago.change(usec: 0)
    Issue.where(id: issue.id).update_all(updated_on: base + 0.95)
    Journal.where(journalized_type: 'Issue', journalized_id: issue.id).update_all(created_on: base + 1.02)
    seen = load(issue, age: false)
    # Der Stempel bewegt sich, ohne dass jemand im Verlauf steht: Die Person hat seit dem Laden nichts getan.
    Issue.where(id: issue.id).update_all(subject: 'Fremd, ohne Verlaufseintrag', updated_on: Time.now)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first)
    assert Issue.exists?(issue.id)
  end

  test 'löschen: In der doppelten Stunde am Ende der Sommerzeit entscheidet die Marke wie sonst' do
    zone = ENV.fetch('TZ', nil)
    %w[UTC Europe/Berlin].each do |name|
      ENV['TZ'] = name
      issue = generate
      seen = load(issue)
      seen[:stamps][issue.id] = Time.utc(2026, 10, 25, 0, 30, 0).iso8601 # 02:30 MESZ
      Issue.where(id: issue.id).update_all(updated_on: Time.utc(2026, 10, 25, 0, 30, 0))
      change_as(@dlopper, issue, subject: "Fremd, #{name}")
      at = Time.utc(2026, 10, 25, 1, 10, 0) # 02:10 MEZ, 40 Minuten später
      Journal.where(journalized_type: 'Issue', journalized_id: issue.id).update_all(created_on: at)
      Issue.where(id: issue.id).update_all(updated_on: at)
      assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first), name
      change_as(@jsmith, issue, description: 'Von mir, danach')
      assert_equal %w[conflict changed], outcome(apply(delete(issue, seen)).first), name
      assert Issue.exists?(issue.id)
    end
  ensure
    zone ? ENV['TZ'] = zone : ENV.delete('TZ')
  end

  # --- Das Projekt, in dem die Person das Ticket sah (Befund J-G3) ---

  test 'löschen: Hat jemand anderes ein Oberticket ins andere Projekt verschoben und das Zwischenticket danach herausgehängt, bleibt es ein Konflikt' do
    top = generate
    between = generate(parent_issue_id: top.id)
    issue = generate(parent_issue_id: between.id)
    child = generate(parent_issue_id: issue.id)
    seen = load(top, between, issue, child)
    change_as(@dlopper, top, project_id: 5)
    change_as(@dlopper, between, parent_issue_id: nil)
    assert_equal [5, [between.id]], [issue.reload.project_id, issue.ancestors.pluck(:id)]
    assert_empty journal_users(issue, seen)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, descendants: [child])).first)
    change_as(@jsmith, child, description: 'Von mir, an der Unteraufgabe')
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, descendants: [child])).first)
    assert_equal 2, Issue.where(id: [issue.id, child.id]).count
  end

  test 'löschen: Hin und zurück durch ein anderes Projekt genommen ist ein Konflikt, solange das Oberticket darüber steht' do
    top = generate
    issue = generate(parent_issue_id: top.id, category_id: 1)
    child = generate(parent_issue_id: issue.id)
    seen = load(top, issue, child)
    change_as(@dlopper, top, project_id: 5)
    change_as(@dlopper, top, project_id: 1)
    assert_equal 1, issue.reload.project_id
    change_as(@jsmith, child, description: 'Von mir, an der Unteraufgabe')
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, descendants: [child])).first)
    assert Issue.exists?(issue.id)
  end

  test 'löschen: Habe ich das Ticket selbst in ein anderes Projekt verschoben, gilt der gesehene Stand weiter – eine frühere Portion, eine verlorene Antwort' do
    issue = generate
    child = generate(parent_issue_id: issue.id)
    seen = load(issue, child)
    result = apply(update(issue.id, { parent_id: nil, project_id: 1 }, { parent_id: nil, project_id: 5 })).first
    assert_equal 'updated', result[:status], result.inspect
    assert_equal [5, 5], [issue.reload.project_id, child.reload.project_id]
    assert_equal 1, seen[:projects][issue.id]
    assert_equal ['deleted'], outcome(apply(delete(issue, seen, descendants: [child])).first)
    assert_empty Issue.where(id: [issue.id, child.id])

    # Hat es jemand anderes verschoben, hilft keine eigene Änderung daran.
    foreign = generate
    seen = load(foreign)
    change_as(@dlopper, foreign, project_id: 5)
    change_as(@jsmith, foreign, description: 'Von mir, danach')
    assert_equal %w[conflict changed], outcome(apply(delete(foreign, seen)).first)
    assert Issue.exists?(foreign.id)
  end

  test 'löschen: Ein anderes Projekt als das gesehene ist auch bei gleichem Stempel ein Konflikt' do
    issue = generate
    seen = load(issue)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, project_id: 5)).first)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, project_id: 'eins')).first)
    assert_equal %w[conflict changed], outcome(apply(delete_unmarked(issue, seen).deep_merge(base: { project_id: 5 })).first)
    assert Issue.exists?(issue.id)
    assert_equal ['deleted'], outcome(apply(delete(issue, seen)).first)
  end

  # --- Der Auftrag muss sagen, was die Person sah (Befund J-G4) ---

  test 'löschen: Ein Auftrag ohne die Stempel der Unteraufgaben ist ungültig – nichts wird gelöscht' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@dlopper, child, subject: 'Von jemand anderem')
    change_as(@jsmith, parent, description: 'Von mir, am Oberticket')
    [delete(parent, seen, descendants: [child]), delete_unmarked(parent, seen, descendants: [child])].each do |change|
      [change[:base].except(:stamps), change[:base].merge(stamps: nil), change[:base].merge(stamps: [])].each do |base|
        result = apply(change.merge(base: base)).first
        assert_equal 'rejected', result[:status], base.inspect
        assert_equal [I18n.t('atto_wbs.errors.invalid_change')], result[:errors]
      end
    end
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  test 'löschen: Fehlt der Stempel einer Unteraufgabe in stamps, ist das ein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    [delete(parent, seen, descendants: [child]), delete_unmarked(parent, seen, descendants: [child])].each do |change|
      result = apply(change.deep_merge(base: { stamps: { child.id => nil } })).first
      assert_equal %w[conflict descendant_changed], outcome(result)
    end
    assert_equal 2, Issue.where(id: [parent.id, child.id]).count
  end

  # --- Ohne Marke und mit unbrauchbarer Marke: nur der gleiche Stempel, wie in 1.1.1 ---

  test 'löschen: Ohne Marke (älteres Bündel, älterer Entwurf) gilt nur der gleiche Stempel – auch eine eigene Änderung ist dann ein Konflikt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    assert_equal 'updated', apply(update(child.id, { due_date: nil }, { due_date: (Date.today + 30).iso8601 })).first[:status]
    assert_equal %w[conflict changed], outcome(apply(delete_unmarked(parent, seen, descendants: [child])).first)
    # Mit dem frisch geladenen Stand (so schickt ihn ein älteres Bündel nach eigenen Portionen) gilt der Auftrag wie bisher.
    fresh = load(parent, child, age: false)
    assert_equal ['deleted'], outcome(apply(delete_unmarked(parent, fresh, descendants: [child])).first)
    assert_empty Issue.where(id: [parent.id, child.id])
  end

  test 'löschen: Ohne Marke ist eine fremde Änderung an einer Unteraufgabe ein Konflikt, eine in derselben Sekunde bleibt wie in 1.1.1 unbemerkt' do
    parent = generate
    child = generate(parent_issue_id: parent.id)
    seen = load(parent, child)
    change_as(@dlopper, child, subject: 'Von jemand anderem')
    result = apply(delete_unmarked(parent, seen, descendants: [child])).first
    assert_equal %w[conflict descendant_changed], outcome(result)
    assert_equal [child.id], result[:ids]
    [parent, child].each { |item| same_second(item, seen) }
    assert_equal ['deleted'], outcome(apply(delete_unmarked(parent, seen, descendants: [child])).first)
  end

  test 'löschen: Eine Marke, die keine ganze Zahl ab 0 ist, gilt als keine – nie wird ihretwegen gelöscht' do
    ['12', 1.5, -1, nil, true, [3], { 'id' => 3 }, 2**70].each do |mark|
      issue = generate
      seen = load(issue)
      change_as(@jsmith, issue, subject: 'Von mir, woanders')
      assert_equal %w[conflict changed], outcome(apply(delete(issue, seen, mark: mark)).first), mark.inspect
      assert Issue.exists?(issue.id)
      # Mit gleichem Stempel wie ohne Marke: gelöscht.
      fresh = load(issue, age: false)
      assert_equal ['deleted'], outcome(apply(delete(issue, fresh, mark: mark)).first), mark.inspect
    end
  end

  test 'löschen: Die Marke 0 (noch kein Verlaufseintrag beim Laden) gilt; eine zu hohe Marke belegt nichts' do
    issue = generate
    foreign = generate
    Journal.delete_all
    seen = load(issue, foreign)
    assert_equal 0, seen[:mark]
    change_as(@jsmith, issue, subject: 'Von mir, woanders')
    change_as(@dlopper, foreign, subject: 'Von jemand anderem')
    assert_equal ['deleted'], outcome(apply(delete(issue, seen)).first)
    assert_equal %w[conflict changed], outcome(apply(delete(foreign, seen)).first)

    late = generate
    seen = load(late)
    change_as(@jsmith, late, subject: 'Von mir, woanders')
    assert_equal %w[conflict changed], outcome(apply(delete(late, seen, mark: Journal.maximum(:id) + 1000)).first)
    assert_equal 2, Issue.where(id: [foreign.id, late.id]).count
  end

  test 'löschen: Wer nicht angemeldet ist, hat keine eigenen Einträge – jeder Eintrag über der Marke ist fremd' do
    anonymous = User.anonymous
    Role.anonymous.add_permission!(:view_issues, :edit_issues, :delete_issues, :add_issue_notes)
    issue = generate
    seen = load(issue)
    assert issue.deletable?(anonymous)
    change_as(anonymous, issue, subject: 'Von irgendwem ohne Anmeldung')
    assert_equal [anonymous.id], journal_users(issue, seen)
    assert_equal %w[conflict changed], outcome(apply(delete(issue, seen), user: anonymous).first)
    assert Issue.exists?(issue.id)
  end
end
