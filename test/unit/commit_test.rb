# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# AttoWbs::Commit sagt, ob gespeichert ist. Hier geht es um Transaktionen, die wirklich festgeschrieben werden oder
# wirklich verloren gehen – darum läuft nichts davon in der Transaktion eines Tests (siehe AttoWbsSecondConnection).
class AttoWbsCommitTest < ActiveSupport::TestCase
  include AttoWbsTestHelper
  include AttoWbsSecondConnection

  self.use_transactional_tests = false

  SUBJECT = 'attoWBS Festschreiben'

  def setup
    clean
  end

  def teardown
    clean
    pool = ActiveRecord::Base.connection_pool
    pool.release_connection
    pool.connections.each { |connection| connection.throw_away! unless connection.in_use? }
  end

  # Der Hook eines anderen Plugins läuft in der Transaktion der Änderung. Fängt er einen Fehler der Datenbank selbst ab,
  # ist sie auf PostgreSQL trotzdem hin, und das COMMIT nimmt sie ohne ein Wort zurück. Auf MySQL/MariaDB geht es weiter.
  def test_a_swallowed_database_error_is_not_reported_as_saved
    outcome = commit do
      swallow { ActiveRecord::Base.connection.execute('SELECT * FROM gibt_es_nicht') }
    end
    assert_equal (postgres? ? [ActiveRecord::StatementInvalid, 0] : [:saved, 1]), outcome
  end

  # Eine Verklemmung nimmt auch auf MySQL/MariaDB die ganze Transaktion zurück, selbst wenn der Hook sie verschluckt.
  # (Auf PostgreSQL ist sie ein Fehler wie jeder andere, siehe oben.)
  def test_a_swallowed_deadlock_is_not_reported_as_saved
    return pass if postgres?

    frames = Array.new(2) { |n| AttoWbsFrame.create!(label: "#{SUBJECT} #{n}", color: 'red', kind: 'nodes', updated_on: Time.current) }
    seen = nil
    outcome = commit { seen = swallow { deadlock(*frames) } }
    assert_equal ActiveRecord::Deadlocked, seen, 'die Verklemmung kam nicht zustande'
    assert_equal [ActiveRecord::StatementInvalid, 0], outcome
  end

  # Die Datenbank hat festgeschrieben, nur ihre Antwort kam zu spät (read_timeout in database.yml). Rails zählt das als
  # zurückgenommen; hier heißt es „steht nicht fest“ – sonst sendete die Karte noch einmal, und das Ticket stünde doppelt da.
  def test_a_commit_whose_answer_came_too_late_is_uncertain
    errors_logged
    [ActiveRecord::AdapterTimeout, ActiveRecord::QueryCanceled, ActiveRecord::ConnectionFailed].each do |kind|
      clean
      assert_equal [AttoWbs::Commit::Uncertain, 1], answered_late(kind.new('zu spät')) { commit }, kind
    end
  end

  # Gegenprobe: Was die Datenbank selbst zurücknimmt, bleibt „nicht gespeichert“.
  def test_a_commit_the_database_refused_is_not_uncertain
    errors_logged
    assert_equal [ActiveRecord::Deadlocked, 0], commit_fails(ActiveRecord::Deadlocked.new('Deadlock found')) { commit }
  end

  private

  def clean
    Issue.where(subject: SUBJECT).delete_all
    AttoWbsFrame.where('label LIKE ?', "#{SUBJECT}%").delete_all
  end

  def postgres?
    ActiveRecord::Base.connection.adapter_name.match?(/postg/i)
  end

  # Legt ein Ticket an, lässt danach den Block laufen (wie einen Hook) und liefert, was Commit dazu sagt und wie viele
  # Tickets eine andere Verbindung sieht.
  def commit
    said = begin
      AttoWbs::Commit.run do
        Issue.insert({ project_id: 1, tracker_id: 1, author_id: 1, subject: SUBJECT, status_id: 1, priority_id: IssuePriority.first.id,
                       created_on: Time.current, updated_on: Time.current, lft: 1, rgt: 2 })
        yield if block_given?
        :saved
      end
    rescue StandardError => e
      e.class
    end
    found = nil
    on_another_connection { found = Issue.where(subject: SUBJECT).count }
    [said, found]
  end

  def swallow
    yield
    nil
  rescue ActiveRecord::StatementInvalid => e
    e.class
  end

  # Diese Sitzung hält den ersten Rahmen und will den zweiten, eine andere umgekehrt. Es trifft diese hier: MySQL und
  # MariaDB nehmen zurück, wer weniger geschrieben hat.
  def deadlock(first, second)
    held = Queue.new
    go = Queue.new
    other = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do |connection|
        connection.transaction do
          200.times { |n| AttoWbsFrameNode.create!(frame_id: 9_000_000, kind: 'issue', ref_id: n + 1) }
          AttoWbsFrame.where(id: second.id).lock.pick(:id)
          held << true
          go.pop
          AttoWbsFrame.where(id: first.id).lock.pick(:id)
          raise ActiveRecord::Rollback
        end
      end
    end
    AttoWbsFrame.where(id: first.id).lock.pick(:id)
    held.pop(timeout: WAIT)
    go << true
    sleep 0.3 # die andere wartet jetzt auf den ersten Rahmen
    AttoWbsFrame.where(id: second.id).lock.pick(:id)
  ensure
    other&.join(WAIT)
  end

  # Das erste COMMIT gelingt, aber statt seiner Bestätigung kommt dieser Fehler.
  def answered_late(error, &)
    pending = true
    late = lambda do |original|
      original.call
      next unless pending

      pending = false
      raise error
    end
    replacing(ActiveRecord::Base.connection.class, :commit_db_transaction, late, &)
  end
end
