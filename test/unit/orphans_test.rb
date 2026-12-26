# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# AttoWbs::Orphans löscht verwaiste Zeilen in zwei Schritten: suchen ohne Sperre, dann nur löschen,
# was gerade niemand festhält. Dass es dabei auf fremde Sperren nicht wartet, zeigt
# sweep_locks_test.rb mit einer zweiten Verbindung.
class AttoWbsOrphansTest < ActiveSupport::TestCase
  def orphans
    AttoWbs::Orphans.without(AttoWbsNode.where(kind: 'issue'), :ref_id, Issue)
  end

  def node(issue_id)
    AttoWbsNode.create!(kind: 'issue', ref_id: issue_id, parent_key: 'p1', rank: 1, updated_on: Time.current)
  end

  # Der Regelfall: Es gibt nichts aufzuräumen. Dann bleibt es bei einer gewöhnlichen Abfrage – keine
  # Transaktion, keine gesperrte Zeile, nichts, worauf ein anderer warten müsste.
  def test_nothing_to_sweep_costs_one_plain_query_and_locks_nothing
    node(1)
    statements = statements_of { assert_equal 0, AttoWbs::Orphans.delete(orphans) }
    assert_equal 1, statements.size, statements.inspect
    assert_match(/\ASELECT /, statements.first)
    assert_no_match(/FOR UPDATE|DELETE/, statements.first)
    assert_equal 1, AttoWbsNode.count
  end

  # Gefundenes wird über seinen Schlüssel gesperrt – nur was frei ist – und dann gelöscht.
  def test_orphans_are_locked_by_key_skipping_locked_rows_and_then_deleted
    node(1)
    node(999_001)
    node(999_002)
    statements = statements_of { assert_equal 2, AttoWbs::Orphans.delete(orphans) }
    assert_equal 3, statements.size, statements.inspect
    assert_no_match(/FOR UPDATE/, statements[0])
    # Die Schlüssel stehen je nach Datenbank als Werte oder als Platzhalter in der Anweisung. Gesperrt wird
    # mit der Bedingung der Suche: Was inzwischen nicht mehr verwaist ist, bleibt.
    assert_match(/\ASELECT .* WHERE .*NOT \(?EXISTS .* AND \S+id\S* IN \([^()]+\) FOR UPDATE SKIP LOCKED\z/, statements[1])
    assert_match(/\ADELETE FROM \S+ WHERE \S+id\S* IN \([^()]+\)\z/, statements[2])
    assert_equal [1], AttoWbsNode.pluck(:ref_id)
  end

  # Viele verwaiste Zeilen (ein großes Projekt wurde gelöscht) gehen in Portionen: je Portion eine kurze
  # Transaktion.
  def test_many_orphans_go_in_slices
    node(2)
    (1..5).each { |n| node(999_000 + n) }
    statements = statements_of { assert_equal 5, AttoWbs::Orphans.delete(orphans, slice: 2) }
    kinds = [/\ASELECT (?!.*FOR UPDATE)/, /FOR UPDATE SKIP LOCKED\z/, /\ADELETE /]
    assert_equal [1, 3, 3], kinds.map { |kind| statements.grep(kind).size }
    assert_equal [2], AttoWbsNode.pluck(:ref_id)
  end

  # Ein Aufräumen fasst höchstens so viele Zeilen an, wie sein Rahmen (Budget) hergibt – sonst kostete
  # ein gelöschtes großes Projekt die nächste Anfrage Sekunden. Der Rest bleibt für das nächste Mal;
  # liegen bleibt auf Dauer nichts.
  def test_a_sweep_touches_only_as_many_rows_as_its_budget_allows
    node(2)
    (1..5).each { |n| node(999_000 + n) }
    statements = statements_of { assert_equal 3, AttoWbs::Orphans.delete(orphans, budget: AttoWbs::Orphans::Budget.new(3)) }
    assert_match(/\ASELECT .* LIMIT /, statements.first)
    assert_equal 3, AttoWbsNode.count
    assert_equal 2, AttoWbs::Orphans.delete(orphans, budget: AttoWbs::Orphans::Budget.new(3))
    assert_equal [2], AttoWbsNode.pluck(:ref_id)
    assert_equal 0, AttoWbs::Orphans.delete(orphans, budget: AttoWbs::Orphans::Budget.new(3))
  end

  # Der Rahmen gilt für ein ganzes Aufräumen, über alle Tabellen: Was die erste Suche verbraucht, fehlt der
  # zweiten. Ist er aufgebraucht, wird nicht einmal mehr gesucht.
  def test_one_budget_is_shared_by_all_searches_of_a_sweep
    (1..3).each { |n| node(999_000 + n) }
    frames = (1..3).map { |n| AttoWbsFrame.create!(label: "Leer #{n}", color: 'red', kind: 'nodes', updated_on: Time.current) }
    empty = AttoWbs::Orphans.without(AttoWbsFrame.all, :id, AttoWbsFrameNode, :frame_id)
    budget = AttoWbs::Orphans::Budget.new(4)
    assert_equal [3, 1], [AttoWbs::Orphans.delete(orphans, budget: budget), AttoWbs::Orphans.delete(empty, budget: budget)]
    assert_equal [0, 2], [AttoWbsNode.count, AttoWbsFrame.where(id: frames.map(&:id)).count]
    assert_equal 0, budget.left
    assert_empty statements_of { assert_equal 0, AttoWbs::Orphans.delete(empty, budget: budget) }
    assert_equal 2, AttoWbs::Orphans.delete(empty)
  end

  # Ohne eigene Angabe gilt die Grenze für eine Anfrage – groß genug für jedes gewöhnliche Aufräumen,
  # klein genug, dass niemand lange auf seine Antwort wartet.
  def test_the_budget_of_a_request_is_bounded
    assert_equal AttoWbs::Orphans::LIMIT, AttoWbs::Orphans::Budget.new.left
    assert_includes 1_000..10_000, AttoWbs::Orphans::LIMIT
    assert_operator AttoWbs::Orphans::LIMIT, :>=, AttoWbs::Orphans::SLICE
  end

  # Gesucht wird mit NOT EXISTS. „NOT IN (SELECT id FROM issues)“ rechnet PostgreSQL nur schnell, solange
  # alle Ticket-Nummern in seinen Arbeitsspeicher passen (bei den Vorgaben rund 260.000); darüber dauert
  # dieselbe Abfrage zig Sekunden – bei jedem Speichern, auch wenn nichts verwaist ist.
  def test_the_search_asks_with_not_exists_and_never_with_not_in
    relations = [orphans,
                 AttoWbs::Orphans.without(AttoWbsFrameNode.where(kind: 'project'), :ref_id, Project),
                 AttoWbs::Orphans.without(AttoWbsFrameNode.all, :frame_id, AttoWbsFrame),
                 AttoWbs::Orphans.without(AttoWbsFrame.all, :id, AttoWbsFrameNode, :frame_id)]
    relations.each do |relation|
      assert_match(/NOT \(?EXISTS \(?SELECT/i, relation.to_sql)
      assert_no_match(/NOT IN/i, relation.to_sql)
    end
  end

  def test_without_finds_exactly_the_rows_that_point_to_nothing
    node(1)
    gone = node(999_001)
    assert_equal [gone.id], orphans.pluck(:id)

    kept = AttoWbsFrame.create!(label: 'Mit', color: 'red', kind: 'nodes', updated_on: Time.current)
    empty = AttoWbsFrame.create!(label: 'Ohne', color: 'red', kind: 'nodes', updated_on: Time.current)
    member = AttoWbsFrameNode.create!(frame_id: kept.id, kind: 'issue', ref_id: 1)
    lost = AttoWbsFrameNode.create!(frame_id: 999_999, kind: 'issue', ref_id: 1)
    assert_equal [empty.id], AttoWbs::Orphans.without(AttoWbsFrame.all, :id, AttoWbsFrameNode, :frame_id).pluck(:id)
    assert_equal [lost.id], AttoWbs::Orphans.without(AttoWbsFrameNode.all, :frame_id, AttoWbsFrame).pluck(:id)
    assert_not_equal member.id, lost.id
  end

  # Zwischen Suchen und Sperren kann eine Zeile wieder gültig werden – ein Rahmen ohne Mitglied bekommt
  # eines. Beim Sperren gilt die Bedingung der Suche noch einmal: Er bleibt.
  def test_a_row_that_is_no_orphan_any_more_when_it_is_locked_stays
    empty = AttoWbsFrame.create!(label: 'Leer', color: 'red', kind: 'nodes', updated_on: Time.current)
    other = AttoWbsFrame.create!(label: 'Auch leer', color: 'red', kind: 'nodes', updated_on: Time.current)
    filled = false
    listener = lambda do |_name, _start, _finish, _id, payload|
      next if filled || payload[:sql] !~ /\ASELECT/ || payload[:sql] =~ /FOR UPDATE/ || payload[:sql] !~ /atto_wbs_frames/

      filled = true # die Suche ist durch: Jetzt bekommt der eine Rahmen ein Mitglied
      AttoWbsFrameNode.create!(frame_id: empty.id, kind: 'issue', ref_id: 1)
    end
    deleted = ActiveSupport::Notifications.subscribed(listener, 'sql.active_record') do
      AttoWbs::Orphans.delete(AttoWbs::Orphans.without(AttoWbsFrame.all, :id, AttoWbsFrameNode, :frame_id))
    end
    assert filled
    assert_equal 1, deleted
    assert_equal [empty.id], AttoWbsFrame.pluck(:id)
    assert_not AttoWbsFrame.exists?(other.id)
  end

  # Eine Datenbank, die SKIP LOCKED nicht kennt (MariaDB vor 10.6, MySQL vor 8.0, andere als PostgreSQL und
  # MySQL/MariaDB): Dort wird wie früher gelöscht – ohne Sperrklausel, wartend –, aber weiter erst nach der
  # Suche und nur, wenn es etwas aufzuräumen gibt.
  def test_a_database_without_skip_locked_deletes_the_plain_way
    AttoWbs::Orphans.stubs(:skip_locked?).returns(false)
    node(1)
    node(999_001)
    node(999_002)
    statements = statements_of { assert_equal 2, AttoWbs::Orphans.delete(orphans) }
    assert_equal 2, statements.size, statements.inspect
    assert_match(/\ASELECT /, statements[0])
    assert_match(/\ADELETE FROM /, statements[1])
    assert_empty statements.grep(/SKIP LOCKED|FOR UPDATE/)
    assert_equal [1], AttoWbsNode.pluck(:ref_id)

    assert_equal 1, statements_of { assert_equal 0, AttoWbs::Orphans.delete(orphans) }.size
  end

  def test_which_databases_know_skip_locked
    version = ->(text) { ActiveRecord::ConnectionAdapters::AbstractAdapter::Version.new(text) }
    database = lambda do |adapter, text = '1', mariadb: false|
      Struct.new(:adapter_name, :database_version, :mariadb?).new(adapter, version.call(text), mariadb)
    end
    assert AttoWbs::Orphans.skip_locked?(database.call('PostgreSQL', '90500'))
    assert AttoWbs::Orphans.skip_locked?(database.call('Mysql2', '10.6.0', mariadb: true))
    assert AttoWbs::Orphans.skip_locked?(database.call('Trilogy', '11.8.10', mariadb: true))
    assert AttoWbs::Orphans.skip_locked?(database.call('Mysql2', '8.0.36'))
    assert_not AttoWbs::Orphans.skip_locked?(database.call('Mysql2', '10.5.29', mariadb: true))
    assert_not AttoWbs::Orphans.skip_locked?(database.call('Mysql2', '5.7.44'))
    assert_not AttoWbs::Orphans.skip_locked?(database.call('Trilogy', '8.0.0'))
    assert_not AttoWbs::Orphans.skip_locked?(database.call('SQLite'))
    assert_not AttoWbs::Orphans.skip_locked?(database.call('SQLServer'))
  end

  private

  # Die Anweisungen, die der Block an die Datenbank schickt, ohne Transaktionsgrenzen.
  def statements_of(&)
    statements = []
    listener = lambda do |_name, _start, _finish, _id, payload|
      statements << payload[:sql].squish unless %w[SCHEMA TRANSACTION].include?(payload[:name]) || payload[:cached]
    end
    ActiveSupport::Notifications.subscribed(listener, 'sql.active_record', &)
    statements
  end
end
