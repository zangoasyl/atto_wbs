# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Fixtures wie in layout_store_test.rb: Projekt 1 mit Unterprojekten 3, 4,
# 5 (privat) und darunter 6. Ticket 1, 2, 3, 7 liegen in Projekt 1, Ticket 5
# in Projekt 3, Ticket 6 im privaten Projekt 5, Ticket 4 in Projekt 2
# (außerhalb der Karte). dlopper (3) ist nur in 1 Mitglied.
class AttoWbsFrameStoreTest < ActiveSupport::TestCase
  include AttoWbsTestHelper

  def setup
    [1, 3, 4, 5, 6].each { |id| Project.find(id).enable_module!(:issue_tracking) }
    @project = Project.find(1)
    @admin = User.find(1)
    @jsmith = User.find(2)
    @dlopper = User.find(3)
  end

  def store(user = @admin, project = @project)
    AttoWbs::FrameStore.new(AttoWbs::MapScope.new(project, user), user)
  end

  def read(user = @admin, project = @project)
    scope = AttoWbs::MapScope.new(project, user)
    AttoWbs::FrameStore.new(scope, user).read(scope.issues.pluck(:id))
  end

  def frame(overrides = {})
    { 'label' => 'Phase 1', 'color' => 'blue', 'kind' => 'nodes', 'nodes' => %w[i1 i2] }.merge(overrides)
  end

  def create(overrides = {}, user = @admin)
    store(user).write('x1' => frame(overrides))[:created].fetch('x1')
  end

  def test_creates_a_frame_and_reads_it
    result = travel_to(Time.utc(2026, 12, 22, 17, 3, 11)) { store.write('x1' => frame) }
    id = AttoWbsFrame.first.id
    assert_equal({ saved: 1, rejected: {}, created: { 'x1' => "f#{id}" } }, result)
    assert_equal [{ id: id, label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: %w[i1 i2],
                    by: 1, at: '2026-12-22T17:03:11Z' }], read
  end

  # Jeder Rahmen nennt, wer ihn zuletzt gespeichert hat (by) und wann (at, UTC auf Sekunden) – nach dem
  # Anlegen und nach jeder Änderung: an der Beschriftung, an der Farbe, an den Mitgliedern.
  def test_a_frame_names_who_saved_it_last_and_when
    stamp = -> { read.first.values_at(:by, :at) }
    key = travel_to(Time.utc(2026, 12, 22, 17, 3, 11.9)) { create }
    assert_equal [1, '2026-12-22T17:03:11Z'], stamp.call

    travel_to(Time.utc(2026, 12, 22, 18, 0, 0)) { store(@jsmith).write(key => frame('label' => 'Phase 2')) }
    assert_equal [2, '2026-12-22T18:00:00Z'], stamp.call

    travel_to(Time.utc(2026, 12, 22, 19, 0, 1)) { store(@dlopper).write(key => frame('label' => 'Phase 2', 'color' => 'red')) }
    assert_equal [3, '2026-12-22T19:00:01Z'], stamp.call

    same = frame('label' => 'Phase 2', 'color' => 'red')
    travel_to(Time.utc(2026, 12, 23, 7, 30, 59)) { store(@jsmith).write(key => same.merge('nodes' => %w[i1 i2 i3])) }
    assert_equal [2, '2026-12-23T07:30:59Z'], stamp.call
    assert_equal %w[i1 i2 i3], read.first[:nodes]
  end

  # Auch wer einen Rahmen nur für sich leert, ändert seine Mitglieder: Löscht jemand, der nicht alle sieht,
  # bleibt der Rahmen mit dem Rest – und nennt ihn als den, der zuletzt gespeichert hat.
  def test_removing_only_the_visible_members_counts_as_a_change_of_the_frame
    key = travel_to(Time.utc(2026, 12, 22, 17, 3, 11)) { create('nodes' => %w[i1 i6]) } # Ticket 6 sieht dlopper nicht
    travel_to(Time.utc(2026, 12, 22, 20, 15, 0)) { assert_equal 1, store(@dlopper).write(key => nil)[:saved] }
    assert_equal [[%w[i6], 3, '2026-12-22T20:15:00Z']], read(@admin).map { |item| item.values_at(:nodes, :by, :at) }
  end

  # Ein Rahmen aus Daten ohne Angabe der Person (die Spalte darf leer sein) nennt null.
  def test_a_frame_without_a_known_saver_names_nobody
    old = AttoWbsFrame.create!(label: 'Alt', color: 'red', kind: 'nodes', updated_on: Time.utc(2026, 1, 2, 3, 4, 5))
    AttoWbsFrameNode.create!(frame_id: old.id, kind: 'issue', ref_id: 1)
    assert_equal [[nil, '2026-01-02T03:04:05Z']], read.map { |item| item.values_at(:by, :at) }
  end

  def test_branch_frame_has_exactly_one_node
    result = store.write('x1' => frame('kind' => 'branch', 'nodes' => ['p3']), 'x2' => frame('kind' => 'branch', 'nodes' => %w[i1 i2]))
    assert_equal 1, result[:saved]
    assert_equal({ 'x2' => 'invalid' }, result[:rejected])
    assert_equal [['branch', ['p3']]], read.map { |item| [item[:kind], item[:nodes]] }
  end

  def test_the_root_of_the_map_can_be_framed
    create('kind' => 'branch', 'nodes' => ['p1'])
    assert_equal [['p1']], read.map { |item| item[:nodes] }
  end

  def test_changes_label_and_color_and_adds_nodes
    key = create
    result = store(@jsmith).write(key => frame('label' => 'Phase 2', 'color' => 'red', 'nodes' => %w[i2 i3 p4]))
    assert_equal({ saved: 1, rejected: {}, created: {} }, result)
    saved = AttoWbsFrame.first
    assert_equal [{ id: key[1..].to_i, label: 'Phase 2', color: 'red', kind: 'nodes', nodes: %w[i1 i2 i3 p4],
                    by: @jsmith.id, at: saved.updated_on.utc.iso8601 }], read
    assert_equal @jsmith.id, saved.updated_by_id
    assert_in_delta Time.current, saved.updated_on, 5
  end

  # Der Browser kennt nur die Mitglieder, die seine Karte geladen hat (Ladegrenze, erledigte
  # ausgeblendet, inzwischen sichtbar Gewordenes). Was er beim Ändern nicht nennt, bleibt im Rahmen.
  def test_changing_a_frame_keeps_the_members_the_request_does_not_name
    key = create('nodes' => %w[i1 i2 i3])
    result = store.write(key => frame('label' => 'Neu', 'color' => 'red', 'nodes' => ['i1']))
    assert_equal({ saved: 1, rejected: {}, created: {} }, result)
    assert_equal [['Neu', 'red', %w[i1 i2 i3]]], read.map { |item| item.values_at(:label, :color, :nodes) }
  end

  def test_the_node_of_a_branch_frame_does_not_change
    key = create('kind' => 'branch', 'nodes' => ['i1'])
    assert_equal({ key => 'invalid' }, store.write(key => frame('kind' => 'branch', 'nodes' => ['i2']))[:rejected])
    assert_equal [%w[i1]], read.map { |item| item[:nodes] }
    assert_equal 1, store.write(key => frame('kind' => 'branch', 'nodes' => ['i1'], 'label' => 'Ast'))[:saved]
    assert_equal [['Ast', %w[i1]]], read.map { |item| item.values_at(:label, :nodes) }
  end

  def test_the_kind_of_a_frame_does_not_change
    key = create
    assert_equal({ key => 'invalid' }, store.write(key => frame('kind' => 'branch', 'nodes' => ['i1']))[:rejected])
    assert_equal 'nodes', read.first[:kind]
  end

  def test_nil_deletes_the_frame
    key = create
    assert_equal({ saved: 1, rejected: {}, created: {} }, store.write(key => nil))
    assert_equal [0, 0], [AttoWbsFrame.count, AttoWbsFrameNode.count]
  end

  def test_label_is_trimmed_and_may_be_empty
    store.write('x1' => frame('label' => "  Phase\u00a01  "), 'x2' => frame('label' => ''), 'x3' => frame('label' => '   '))
    assert_equal ["Phase\u00a01", '', ''], read.map { |item| item[:label] }
  end

  def test_nodes_are_kept_in_order_without_duplicates
    create('nodes' => %w[i3 i1 i3 p3 i1])
    assert_equal %w[i3 i1 p3], read.first[:nodes]
  end

  def test_rejects_invalid_frames_but_saves_the_rest
    result = store.write(
      'x1' => frame('label' => 'a' * 61), 'x2' => frame('label' => 5), 'x3' => frame('color' => 'magenta'),
      'x4' => frame('kind' => 'circle'), 'x5' => frame('nodes' => []), 'x6' => frame('nodes' => 'i1'),
      'x7' => frame('nodes' => ['i01']), 'x8' => nil, 'x9' => 'frame', 'y1' => frame, 'f0' => frame, 'fx' => frame,
      'x10' => frame('nodes' => (1..501).map { |n| "i#{n}" }), 'x11' => frame('label' => 'a' * 60)
    )
    assert_equal 1, result[:saved]
    assert_equal %w[f0 fx x1 x10 x2 x3 x4 x5 x6 x7 x8 x9 y1], result[:rejected].keys.sort
    # x10 nennt mehr Knoten, als ein Rahmen fasst: Das hat seinen eigenen Grund.
    assert_equal 'full', result[:rejected]['x10']
    assert_equal ['invalid'], result[:rejected].except('x10').values.uniq
    assert_equal ['a' * 60], read.map { |item| item[:label] }
  end

  def test_rejects_frames_without_a_node_in_the_map_and_unknown_frames
    result = store.write('x2' => frame('nodes' => ['p2']), 'x3' => frame('nodes' => ['i999999']),
                         'x4' => frame('kind' => 'branch', 'nodes' => ['i4']), 'f999999' => frame, 'f999998' => nil)
    assert_equal 0, result[:saved]
    assert_equal %w[f999998 f999999 x2 x3 x4], result[:rejected].keys.sort
    assert_equal ['unknown'], result[:rejected].values.uniq
    assert_equal 0, AttoWbsFrame.count
  end

  # Ein Mitglied, das es inzwischen nicht mehr gibt (oder das die Person nicht sieht), kostet nicht
  # den ganzen Rahmen: Er entsteht mit den übrigen.
  def test_members_that_are_gone_are_left_out_and_the_frame_is_saved
    result = store.write('x1' => frame('nodes' => %w[i1 i999999 i4 i2]))
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [%w[i1 i2]], read.map { |item| item[:nodes] }

    key = result[:created].fetch('x1')
    Issue.find(3).destroy
    result = store.write(key => frame('label' => 'Phase 2', 'nodes' => %w[i1 i2 i3 i7]))
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [['Phase 2', %w[i1 i2 i7]]], read.map { |item| [item[:label], item[:nodes]] }
  end

  # Zwei Personen nehmen zugleich dasselbe Ticket in denselben Rahmen: Die zweite Zeile stößt an
  # den eindeutigen Index. Das Speichern wiederholt sich und findet das Mitglied dann vor.
  def test_adding_a_member_someone_else_just_added_does_not_fail
    key = create
    calls = 0
    original = AttoWbsFrameNode.method(:create!)
    AttoWbsFrameNode.define_singleton_method(:create!) do |**attributes|
      calls += 1
      original.call(**attributes)
      raise ActiveRecord::RecordNotUnique, 'doppelt' if calls == 1
    end
    result = store.write(key => frame('nodes' => %w[i1 i2 i3]))
    assert_equal({ saved: 1, rejected: {}, created: {} }, result)
    assert_equal [%w[i1 i2 i3]], read.map { |item| item[:nodes] }
  ensure
    AttoWbsFrameNode.singleton_class.send(:remove_method, :create!)
  end

  # Auf MySQL/MariaDB kann das Speichern einem gleichzeitigen Speichern oder Aufräumen als Opfer eines
  # Deadlocks weichen müssen; die Datenbank hat dann alles zurückgenommen. Noch einmal von vorn.
  def test_a_deadlock_while_saving_is_tried_again
    key = create
    calls = 0
    original = AttoWbsFrameNode.method(:create!)
    AttoWbsFrameNode.define_singleton_method(:create!) do |**attributes|
      calls += 1
      original.call(**attributes)
      raise ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock' if calls == 1
    end
    result = store.write(key => frame('nodes' => %w[i1 i2 i3]), 'x1' => frame('label' => 'Neu', 'nodes' => ['i7']))
    assert_equal({ saved: 2, rejected: {}, created: { 'x1' => "f#{AttoWbsFrame.last.id}" } }, result)
    assert_equal [['Phase 1', %w[i1 i2 i3]], ['Neu', %w[i7]]], read.map { |item| item.values_at(:label, :nodes) }
  ensure
    AttoWbsFrameNode.singleton_class.send(:remove_method, :create!)
  end

  # Auch ein zweiter Deadlock in Folge ist noch kein Fehler: Das Speichern gelingt beim dritten Anlauf.
  def test_a_save_that_deadlocks_twice_in_a_row_succeeds_on_the_third_attempt
    key = create
    attempts = failing_attempts(2) do
      result = store.write(key => frame('nodes' => %w[i1 i2 i3]), 'x1' => frame('label' => 'Neu', 'nodes' => ['i7']))
      assert_equal({ saved: 2, rejected: {}, created: { 'x1' => "f#{AttoWbsFrame.last.id}" } }, result)
    end
    assert_equal 3, attempts
    assert_equal [['Phase 1', %w[i1 i2 i3]], ['Neu', %w[i7]]], read.map { |item| item.values_at(:label, :nodes) }
  end

  # Die Zahl der Anläufe ist begrenzt. Nach dem letzten gilt der Fehler der Datenbank, und gespeichert
  # ist nichts.
  def test_a_save_that_deadlocks_every_time_gives_up_after_the_last_attempt
    key = create
    attempts = failing_attempts(99) do
      assert_raises(ActiveRecord::Deadlocked) do
        store.write(key => frame('label' => 'Neu', 'nodes' => %w[i1 i2 i3]), 'x1' => frame)
      end
    end
    assert_equal AttoWbs::Retry::ATTEMPTS, attempts
    assert_equal [['Phase 1', %w[i1 i2]]], read.map { |item| item.values_at(:label, :nodes) }
  end

  # Was kein Deadlock und keine doppelte Zeile ist, wird nicht wiederholt – hier die abgelaufene
  # Wartezeit auf eine Sperre.
  def test_an_error_that_is_no_deadlock_is_not_tried_again
    attempts = failing_attempts(99, ActiveRecord::LockWaitTimeout) do
      assert_raises(ActiveRecord::LockWaitTimeout) { store.write('x1' => frame) }
    end
    assert_equal 1, attempts
    assert_equal 0, AttoWbsFrame.count
  end

  # Scheitert ein Anlauf mittendrin – hier beim Mitglied des zweiten Rahmens –, bleibt von ihm nichts
  # zurück: Der Rahmen davor ist wieder der alte, und der neue ist nicht angelegt.
  def test_a_save_that_fails_midway_leaves_nothing_behind
    key = create
    AttoWbsFrameNode.stubs(:create!).raises(ActiveRecord::LockWaitTimeout, 'Lock wait timeout exceeded')
    assert_raises(ActiveRecord::LockWaitTimeout) do
      store.write(key => frame('label' => 'Neu', 'color' => 'red'), 'x1' => frame('label' => 'Zweiter', 'nodes' => ['i7']))
    end
    assert_equal [['Phase 1', 'blue', %w[i1 i2]]], read.map { |item| item.values_at(:label, :color, :nodes) }
    assert_equal 1, AttoWbsFrame.count
  end

  # Die Hilfe failing_attempts zählt die Anläufe des Speicherns. Das Aufräumen danach öffnet eigene
  # Transaktionen (Orphans) auf demselben Modell: Die sind nicht gemeint und scheitern auch nicht mit.
  def test_failing_attempts_counts_the_attempts_of_the_save_and_not_the_sweep
    empty = AttoWbsFrame.create!(label: 'Leer', color: 'red', kind: 'nodes', updated_on: Time.current)
    attempts = failing_attempts(1) { assert_equal 1, store.write('x1' => frame)[:saved] }
    assert_equal 2, attempts
    assert_not AttoWbsFrame.exists?(empty.id)
  end

  # Aufräumen ist Kür und läuft, nachdem alles festgeschrieben ist. Scheitert es an der Datenbank –
  # auf MySQL/MariaDB etwa als Opfer eines Deadlocks mit dem Speichern eines anderen –, bleibt das
  # Gespeicherte gespeichert und die Antwort dieselbe; der Fehler steht im Protokoll.
  def test_a_database_error_while_sweeping_does_not_fail_the_save
    logged = []
    Rails.logger.stubs(:warn).with { |text| logged << text }
    AttoWbs::Orphans.expects(:delete).at_least_once.raises(ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock')
    result = store.write('x1' => frame)
    assert_equal({ saved: 1, rejected: {}, created: { 'x1' => "f#{AttoWbsFrame.first.id}" } }, result)
    assert_equal [%w[i1 i2]], read.map { |item| item[:nodes] }
    assert_equal 1, logged.count { |text| text.include?('attoWBS') && text.include?('Deadlock found') }
    assert_nil store.sweep
  end

  # Gelöscht wird nur, was gerade niemand sperrt (SKIP LOCKED, siehe sweep_locks_test.rb). Eine
  # Datenbank, die das nicht kennt, lehnt die Anweisung ab: Auch das ist nur ein Fehler beim Aufräumen.
  def test_a_database_that_refuses_to_skip_locked_rows_does_not_fail_the_save
    AttoWbsFrameNode.create!(frame_id: 999_999, kind: 'issue', ref_id: 1)
    logged = []
    Rails.logger.stubs(:warn).with { |text| logged << text }
    ActiveRecord::Relation.any_instance.stubs(:lock).raises(ActiveRecord::StatementInvalid, 'syntax error at or near "SKIP"')
    result = store.write('x1' => frame)
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [%w[i1 i2]], read.map { |item| item[:nodes] }
    assert AttoWbsFrameNode.exists?(frame_id: 999_999)
    assert_equal 1, logged.count { |text| text.include?('attoWBS') && text.include?('SKIP') }
  end

  def test_a_label_with_a_nul_character_is_invalid
    assert_equal({ 'x1' => 'invalid' }, store.write('x1' => frame('label' => "a\u0000b"))[:rejected])
  end

  # Eine Anfrage legt nicht beliebig viele Mitglieder an: Was über die Grenze geht, wird abgelehnt.
  def test_a_request_takes_only_so_many_members_in_all
    limit = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS
    full = (limit / AttoWbs::FrameStore::MAX_MEMBERS)
    frames = (1..(full + 1)).to_h { |n| ["x#{n}", frame('nodes' => %w[i1 i2] + (1..498).map { |m| "i#{900_000 + m}" })] }
    result = store.write(frames)
    assert_equal full, result[:saved]
    assert_equal({ "x#{full + 1}" => 'invalid' }, result[:rejected])
  end

  # Die Grenze kostet nur den Rahmen, der nicht mehr hineinpasst. Eine Löschung nennt keine
  # Mitglieder: Sie geht immer, auch wenn die Grenze davor schon erreicht war.
  def test_a_deletion_after_the_member_limit_is_not_refused
    gone = create('label' => 'Weg')
    full = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS / AttoWbs::FrameStore::MAX_MEMBERS
    frames = (1..(full + 1)).to_h { |n| ["x#{n}", crowded(AttoWbs::FrameStore::MAX_MEMBERS)] }
    result = store.write(frames.merge(gone => nil))
    assert_equal({ "x#{full + 1}" => 'invalid' }, result[:rejected])
    assert_equal full + 1, result[:saved]
    assert_not_includes read.map { |item| item[:label] }, 'Weg'
  end

  # Auch geänderte Rahmen zählen für die Grenze, mit allem, was sie nennen: Der eine zu viel bleibt, wie
  # er war.
  def test_changed_frames_count_for_the_member_limit_too
    most = AttoWbs::FrameStore::MAX_MEMBERS
    full = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS / most
    keys = (1..(full + 1)).map { |n| create('label' => "Alt #{n}") }
    result = store.write(keys.to_h { |key| [key, crowded(most).merge('label' => 'Neu')] })
    assert_equal({ keys.last => 'invalid' }, result[:rejected])
    assert_equal full, result[:saved]
    assert_equal (['Neu'] * full) + ["Alt #{full + 1}"], read.sort_by { |item| item[:id] }.map { |item| item[:label] }
  end

  # --- Die Grenze je Rahmen (MAX_MEMBERS) ---

  # Ändern nimmt genannte Knoten dazu. Kein Rahmen wächst dabei über die Grenze: Die Änderung, mit der
  # es mehr würden, wird mit dem Grund „full“ abgelehnt, und der Rahmen bleibt, wie er war.
  def test_a_frame_never_grows_beyond_the_member_limit
    ids = many_issues(MOST + 10)
    key = frame_with(ids.first(MOST))
    result = store.write(key => frame('label' => 'Größer', 'nodes' => keys(ids.last(10))))
    assert_equal [0, { key => 'full' }], [result[:saved], result[:rejected]]
    assert_equal MOST, members_of(key)
    assert_equal 'Voll', AttoWbsFrame.find(key[1..].to_i).label
  end

  # Bis genau an die Grenze lässt sich ein Rahmen füllen; der eine Knoten mehr geht nicht.
  def test_a_frame_can_be_filled_up_to_the_member_limit_but_not_beyond
    ids = many_issues(MOST + 1)
    key = frame_with(ids.first(MOST - 5))
    assert_equal({ key => 'full' }, store.write(key => frame('nodes' => keys(ids.last(6))))[:rejected])
    assert_equal MOST - 5, members_of(key)
    assert_equal 1, store.write(key => frame('nodes' => keys(ids.last(6).first(5))))[:saved]
    assert_equal MOST, members_of(key)
  end

  # Ein Rahmen an der Grenze bleibt änderbar – Beschriftung und Farbe, mit allen seinen Mitgliedern
  # genannt, wie der Browser es tut – und löschbar.
  def test_a_frame_at_the_member_limit_can_still_be_changed_and_deleted
    ids = many_issues(MOST + 1)
    key = frame_with(ids.first(MOST))
    result = store.write(key => frame('label' => 'Neu', 'color' => 'red', 'nodes' => keys(ids.first(MOST))))
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [['Neu', 'red', MOST]], read.map { |item| [item[:label], item[:color], item[:nodes].size] }

    # Mit einem Knoten mehr nennt die Anfrage 501: Abgelehnt wird sie, weil der Rahmen voll ist.
    result = store.write(key => frame('label' => 'Größer', 'nodes' => keys(ids)))
    assert_equal [0, { key => 'full' }], [result[:saved], result[:rejected]]
    assert_equal ['Neu', MOST], [read.first[:label], members_of(key)]

    assert_equal [1, {}], store.write(key => nil).values_at(:saved, :rejected)
    assert_equal [0, 0], [AttoWbsFrame.count, AttoWbsFrameNode.count]
  end

  # Ein Rahmen, der in alten Daten schon über der Grenze liegt, bleibt ebenfalls änderbar und löschbar.
  # Der Browser nennt beim Ändern alle Mitglieder, die er kennt – hier mehr als MAX_MEMBERS.
  def test_a_frame_that_is_already_over_the_member_limit_can_still_be_changed_and_deleted
    ids = many_issues(MOST + 11)
    key = frame_with(ids.first(MOST + 10))
    result = store.write(key => frame('label' => 'Neu', 'color' => 'red', 'nodes' => keys(ids.first(MOST + 10))))
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal [['Neu', 'red', MOST + 10]], read.map { |item| [item[:label], item[:color], item[:nodes].size] }

    # Wachsen kann er nicht mehr.
    assert_equal({ key => 'full' }, store.write(key => frame('label' => 'Größer', 'nodes' => keys(ids.last(1))))[:rejected])
    assert_equal ['Neu', MOST + 10], [read.first[:label], members_of(key)]

    assert_equal [1, {}], store.write(key => nil).values_at(:saved, :rejected)
    assert_equal [0, 0], [AttoWbsFrame.count, AttoWbsFrameNode.count]
  end

  # Ein neuer Rahmen um mehr Knoten, als ein Rahmen fasst, wird mit demselben Grund abgelehnt; genau
  # MAX_MEMBERS Knoten gehen.
  def test_a_new_frame_takes_exactly_as_many_nodes_as_a_frame_holds
    ids = many_issues(MOST + 1)
    result = store.write('x1' => frame('label' => 'Zu groß', 'nodes' => keys(ids)),
                         'x2' => frame('label' => 'Passt', 'nodes' => keys(ids.first(MOST))),
                         # Ein Ast-Rahmen hat genau einen Knoten: Mit so vielen ist er unbrauchbar, nicht voll.
                         'x3' => frame('kind' => 'branch', 'nodes' => keys(ids)))
    assert_equal [1, { 'x1' => 'full', 'x3' => 'invalid' }], [result[:saved], result[:rejected]]
    assert_equal [['Passt', MOST]], read.map { |item| [item[:label], item[:nodes].size] }
  end

  # Für die Grenze zählt, was im Rahmen steht und was dazukäme: Mitglieder, die die Person nicht sieht,
  # zählen mit; genannte Knoten, die es nicht gibt oder die sie nicht sieht, kommen nicht dazu und
  # zählen nicht.
  def test_the_member_limit_counts_hidden_members_and_ignores_named_nodes_that_are_not_added
    ids = many_issues(MOST)
    key = frame_with([6] + ids.first(MOST - 2)) # Ticket 6 sieht dlopper nicht; ein Platz ist frei
    unknown = %w[i6 i4 i999999]
    result = store(@dlopper).write(key => frame('nodes' => keys(ids.last(2)) + unknown))
    assert_equal({ key => 'full' }, result[:rejected])
    result = store(@dlopper).write(key => frame('nodes' => keys(ids.last(1)) + unknown))
    assert_equal [1, {}], [result[:saved], result[:rejected]]
    assert_equal MOST, members_of(key)
  end

  # Was kein Rahmen aufnehmen kann, wird gar nicht erst nachgeschlagen: Nennt eine Änderung mehr neue
  # Knoten, als ein Rahmen fasst, sucht das Speichern nicht nach ihnen. So bleibt die Abfrage nach
  # sichtbaren Tickets begrenzt, obwohl ein bestehender Rahmen mehr als MAX_MEMBERS Knoten nennen darf.
  def test_nodes_no_frame_could_take_are_not_looked_up
    key = create
    strangers = (1..(MOST + 1)).map { |n| "i#{700_000 + n}" }
    asked = []
    listener = lambda do |_name, _start, _finish, _id, payload|
      binds = payload[:type_casted_binds]
      asked << "#{payload[:sql]} #{Array(binds.respond_to?(:call) ? binds.call : binds).join(' ')}"
    end
    result = ActiveSupport::Notifications.subscribed(listener, 'sql.active_record') do
      store.write(key => frame('nodes' => %w[i1 i2] + strangers), 'x1' => frame('nodes' => ['i700001']))
    end
    assert_equal({ key => 'full', 'x1' => 'unknown' }, result[:rejected])
    assert_not_empty asked.grep(/\b700001\b/), 'der kleine Rahmen daneben wird nachgeschlagen'
    assert_empty asked.grep(/\b700002\b/)
  end

  # Mehr als eine ganze Anfrage speichern dürfte, nennt auch ein bestehender Rahmen nicht.
  def test_a_change_that_names_more_nodes_than_a_request_may_save_is_invalid
    key = create
    limit = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS
    assert_equal({ key => 'invalid' }, store.write(key => frame('nodes' => %w[i1 i2] * ((limit / 2) + 1)))[:rejected])
    assert_equal [1, {}], store.write(key => frame('label' => 'Neu', 'nodes' => %w[i1 i2] * (limit / 2))).values_at(:saved, :rejected)
    assert_equal 'Neu', read.first[:label]
  end

  # Der Browser macht aus dem Grund „full“ einen Satz (config/locales, atto_wbs.js). Der nennt die Grenze.
  def test_the_reason_full_has_its_text_in_both_languages_and_names_the_limit
    %i[de en].each do |locale|
      %w[one many].each do |form|
        text = I18n.t("atto_wbs.js.saved_frames_full_#{form}", locale: locale, default: '')
        assert_includes text, MOST.to_s, "saved_frames_full_#{form} (#{locale})"
      end
    end
  end

  # Kein Aufräumen fragt mit „NOT IN (SELECT …)“: siehe orphans_test.rb.
  def test_the_sweep_never_asks_with_not_in
    statements = []
    listener = ->(_name, _start, _finish, _id, payload) { statements << payload[:sql] }
    ActiveSupport::Notifications.subscribed(listener, 'sql.active_record') { store.sweep }
    assert_equal 4, statements.grep(/NOT \(?EXISTS/i).size, statements.inspect
    assert_empty statements.grep(/NOT IN/i)
  end

  # Ein Rahmen, der den Rest der Grenze sprengt, wird übersprungen; kleinere danach, die noch Platz
  # haben, werden gespeichert – neue wie geänderte.
  def test_a_frame_over_the_member_limit_costs_only_itself
    kept = create('label' => 'Alt', 'nodes' => ['i3'])
    most = (AttoWbs::FrameStore::MAX_REQUEST_MEMBERS / AttoWbs::FrameStore::MAX_MEMBERS) - 1
    frames = (1..most).to_h { |n| ["x#{n}", crowded(AttoWbs::FrameStore::MAX_MEMBERS)] }
    frames['x100'] = crowded(AttoWbs::FrameStore::MAX_MEMBERS - 200) # jetzt sind noch 200 frei
    frames['x101'] = crowded(AttoWbs::FrameStore::MAX_MEMBERS)
    frames['x102'] = frame('label' => 'Klein')
    frames[kept] = frame('label' => 'Neu', 'nodes' => %w[i3 i7])
    result = store.write(frames)
    assert_equal({ 'x101' => 'invalid' }, result[:rejected])
    assert_equal most + 3, result[:saved]
    assert_equal [['Neu', %w[i3 i7]], ['Klein', %w[i1 i2]]], read.map { |item| item.values_at(:label, :nodes) }.values_at(0, -1)
  end

  # Für die Grenze zählt nur, was gespeichert wird. Rahmen, die aus einem anderen Grund abgelehnt
  # werden – unbrauchbare Angaben, unbrauchbarer Schlüssel, zu viele Knoten, kein Knoten der Karte,
  # unbekannter Rahmen, andere Art –, verbrauchen nichts davon, auch wenn sie viele Mitglieder nennen:
  # Die gültigen Rahmen danach passen alle hinein.
  def test_frames_rejected_for_another_reason_do_not_use_up_the_member_limit
    most = AttoWbs::FrameStore::MAX_MEMBERS
    branch = create('kind' => 'branch', 'nodes' => ['i3'])
    refused = {
      'x901' => crowded(most).merge('label' => 'a' * 61), 'y1' => crowded(most), 'x902' => crowded(most + 1),
      'x903' => frame('nodes' => (1..most).map { |m| "i#{900_000 + m}" }), 'f999999' => crowded(most), branch => crowded(most)
    }
    full = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS / most
    result = store.write(refused.merge((1..full).to_h { |n| ["x#{n}", crowded(most)] }))
    reasons = { 'x901' => 'invalid', 'y1' => 'invalid', 'x902' => 'full',
                'x903' => 'unknown', 'f999999' => 'unknown', branch => 'invalid' }
    assert_equal reasons, result[:rejected]
    assert_equal full, result[:saved]
    assert_equal full + 1, read.size

    # Die Grenze selbst gilt weiter: Jetzt ist sie erreicht, und der nächste Rahmen passt nicht mehr.
    again = store.write(refused.merge((1..(full + 1)).to_h { |n| ["x#{n}", crowded(most)] }))
    assert_equal reasons.merge("x#{full + 1}" => 'invalid'), again[:rejected]
  end

  # Ein Knoten, den ein Rahmen mehrfach nennt, wird einmal gespeichert und zählt einmal.
  def test_a_member_named_twice_counts_once_for_the_member_limit
    most = AttoWbs::FrameStore::MAX_MEMBERS
    full = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS / most
    result = store.write((1..(full + 1)).to_h { |n| ["x#{n}", frame('nodes' => %w[i1 i2] * (most / 2))] })
    assert_equal [full + 1, {}], [result[:saved], result[:rejected]]
    assert_equal [%w[i1 i2]], read.map { |item| item[:nodes] }.uniq
  end

  # Ob ein Rahmen gespeichert wird, steht erst fest, wenn bekannt ist, welche seiner Knoten die Person
  # sieht. Gesucht wird deshalb nach den Knoten aller brauchbaren Rahmen der Anfrage, nicht nur nach
  # denen, die in die Grenze passen: im äußersten Fall MAX_FRAMES Rahmen mit je MAX_MEMBERS Knoten in
  # einer Abfrage. Auch die wird beantwortet; gespeichert wird, was in die Grenze passt.
  def test_the_largest_request_is_answered
    most = AttoWbs::FrameStore::MAX_MEMBERS
    frames = (1..AttoWbs::FrameStore::MAX_FRAMES).to_h do |n|
      ["x#{n}", frame('nodes' => %w[i1 i2] + (1..(most - 2)).map { |m| "i#{1_000_000 + (n * 1_000) + m}" })]
    end
    result = store.write(frames)
    full = AttoWbs::FrameStore::MAX_REQUEST_MEMBERS / most
    assert_equal full, result[:saved]
    assert_equal [frames.size - full, ['invalid']], [result[:rejected].size, result[:rejected].values.uniq]
    assert_equal [%w[i1 i2]], read.map { |item| item[:nodes] }.uniq
  end

  # Zeilen ohne Rahmen (z. B. nach einem Löschen an attoWBS vorbei) räumt das Aufräumen mit weg.
  def test_sweep_removes_members_without_a_frame
    key = create
    AttoWbsFrame.where(id: key[1..].to_i).delete_all
    assert_equal 2, AttoWbsFrameNode.count
    store.sweep
    assert_equal 0, AttoWbsFrameNode.count
  end

  def test_members_the_user_cannot_see_are_neither_shown_nor_lost
    key = create('nodes' => %w[i1 i6 p5]) # Ticket 6 und Projekt 5 sieht dlopper nicht
    assert_equal [%w[i1]], read(@dlopper).map { |item| item[:nodes] }
    # Ein Ticket zu nennen, das die Person nicht sieht, nimmt es nicht in den Rahmen – und die Antwort
    # verrät nichts darüber, ob es das Ticket gibt.
    fresh = store(@dlopper).write('x1' => frame('nodes' => %w[i2 i6]), 'x2' => frame('nodes' => %w[i2 i999999]))
    assert_equal [2, {}], [fresh[:saved], fresh[:rejected]]
    assert_equal [%w[i2], %w[i2]], read(@admin).last(2).map { |item| item[:nodes] }
    store(@admin).write(fresh[:created].to_h { |_, made| [made, nil] })

    store(@dlopper).write(key => frame('label' => 'Meins', 'nodes' => %w[i2 i3]))
    assert_equal [['Meins', %w[i1 i2 i3]]], read(@dlopper).map { |item| [item[:label], item[:nodes]] }
    assert_equal %w[i1 i2 i3 i6 p5], read(@admin).first[:nodes].sort

    # Löschen nimmt nur heraus, was die Person sieht; der Rest bleibt für die anderen.
    assert_equal({ saved: 1, rejected: {}, created: {} }, store(@dlopper).write(key => nil))
    assert_empty read(@dlopper)
    assert_equal %w[i6 p5], read(@admin).first[:nodes].sort
  end

  def test_a_frame_without_visible_members_does_not_exist_for_the_user
    key = create('nodes' => ['i6'])
    assert_empty read(@dlopper)
    assert_equal({ key => 'unknown' }, store(@dlopper).write(key => frame)[:rejected])
    assert_equal({ key => 'unknown' }, store(@dlopper).write(key => nil)[:rejected])
    assert_equal ['Phase 1'], read(@admin).map { |item| item[:label] }
  end

  def test_frames_of_other_maps_are_not_read
    scope = AttoWbs::MapScope.new(Project.find(2), @admin)
    Project.find(2).enable_module!(:issue_tracking)
    AttoWbs::FrameStore.new(scope, @admin).write('x1' => frame('nodes' => ['i4']))
    assert_equal 1, AttoWbsFrame.count
    assert_empty read
  end

  def test_same_frame_shows_in_the_map_of_the_subproject
    create('nodes' => %w[i1 i5])
    assert_equal [%w[i5]], read(@admin, Project.find(3)).map { |item| item[:nodes] }
  end

  def test_deleted_issues_leave_their_frames_and_empty_frames_go
    create('nodes' => %w[i1 i2])
    Issue.find(1).destroy
    store.write({})
    assert_equal [%w[i2]], read.map { |item| item[:nodes] }
    Issue.find(2).destroy
    store.write({})
    assert_equal [0, 0], [AttoWbsFrame.count, AttoWbsFrameNode.count]
  end

  def test_empty_write_changes_nothing
    assert_equal({ saved: 0, rejected: {}, created: {} }, store.write({}))
  end

  def test_frames_come_in_the_order_they_were_made
    store.write('x2' => frame('label' => 'B'), 'x1' => frame('label' => 'A'))
    assert_equal read.map { |item| item[:id] }.sort, read.map { |item| item[:id] }
    assert_equal %w[A B].sort, read.map { |item| item[:label] }.sort
  end

  def test_number_of_queries_does_not_grow_with_the_number_of_frames
    store.write('x1' => frame, 'x2' => frame)
    few = count_queries { read }
    store.write((3..12).to_h { |n| ["x#{n}", frame('nodes' => %w[i1 i3 p3])] })
    assert_equal few, count_queries { read }
  end

  # Erst sperren, dann nachsehen, was in der Karte liegt, dann schreiben: Das Sperren kann auf einen anderen
  # warten, und was davor nachgesehen wäre, stimmte danach vielleicht nicht mehr (siehe
  # layout_save_concurrency_test.rb). Gesperrt werden nur die Rahmen und ihre Mitglieder, nie ein Ticket.
  def test_frames_are_locked_before_the_tickets_are_looked_up_and_tickets_are_never_locked
    changed = frame_with([1, 2])
    removed = frame_with([3])
    result = nil
    statements = statements_of { result = store.put(removed => nil, changed => frame('label' => 'Voll', 'nodes' => %w[i1 i2 i3]), 'x1' => frame) }
    assert_equal [3, {}], [result[:saved], result[:rejected]]
    locks, looks = statements.grep(/\A\s*SELECT/i).partition { |sql| sql.match?(/FOR UPDATE/i) }
    assert_equal 2, locks.size, 'eine Abfrage für die Rahmen, eine für ihre Mitglieder'
    assert_equal %w[atto_wbs_frames atto_wbs_frame_nodes], locks.map { |sql| sql[/FROM .(\w+)/, 1] }
    assert_not_empty looks.grep(/FROM .issues./)
    writes = statements.grep(/\A\s*(INSERT|UPDATE|DELETE)/i)
    order = [locks.last, looks.first, looks.last, writes.first].map { |sql| statements.index(sql) }
    assert_equal order.sort, order
  end

  private

  MOST = AttoWbs::FrameStore::MAX_MEMBERS

  # So viele Tickets in Projekt 1, auf dem kurzen Weg angelegt (ohne Redmines Regeln – hier zählt nur,
  # dass sie in der Karte liegen); liefert ihre Nummern.
  def many_issues(count)
    now = Time.current
    Issue.insert_all((1..count).map do |n|
      { project_id: 1, tracker_id: 1, status_id: 1, priority_id: 5, author_id: 1, subject: "Viele #{n}",
        created_on: now, updated_on: now }
    end)
    Issue.where('subject LIKE ?', 'Viele %').order(:id).pluck(:id)
  end

  # Ein gespeicherter Rahmen um diese Tickets, an FrameStore vorbei angelegt (schnell – und so entstehen
  # auch Rahmen, wie alte Daten sie führen können: über der Grenze). Liefert seinen Schlüssel.
  def frame_with(issue_ids)
    made = AttoWbsFrame.create!(label: 'Voll', color: 'blue', kind: 'nodes', updated_by_id: 1, updated_on: Time.current)
    AttoWbsFrameNode.insert_all(issue_ids.map { |id| { frame_id: made.id, kind: 'issue', ref_id: id } })
    "f#{made.id}"
  end

  def keys(issue_ids)
    issue_ids.map { |id| "i#{id}" }
  end

  def members_of(key)
    AttoWbsFrameNode.where(frame_id: key[1..].to_i).count
  end

  # Ein Rahmen, der so viele Mitglieder nennt; in der Karte liegen davon nur Ticket 1 und 2.
  def crowded(members)
    frame('nodes' => %w[i1 i2] + (1..(members - 2)).map { |m| "i#{900_000 + m}" })
  end

  def statements_of(&)
    statements = []
    listener = lambda do |_name, _start, _finish, _id, payload|
      statements << payload[:sql] unless %w[SCHEMA TRANSACTION].include?(payload[:name])
    end
    ActiveSupport::Notifications.subscribed(listener, 'sql.active_record', &)
    statements
  end

  def count_queries(&)
    count = 0
    counter = lambda do |_name, _start, _finish, _id, payload|
      count += 1 unless %w[SCHEMA TRANSACTION].include?(payload[:name]) || payload[:cached]
    end
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record', &)
    count
  end
end
