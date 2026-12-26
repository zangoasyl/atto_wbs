# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# AttoWbs::Retry wiederholt ein Speichern, das die Datenbank zurückgenommen hat (Deadlock) oder das an
# den eindeutigen Index gestoßen ist – ein paarmal, mit kurzer, wachsender Pause, dann gilt der Fehler.
class AttoWbsRetryTest < ActiveSupport::TestCase
  def setup
    @waits = []
    AttoWbs::Retry.stubs(:wait).with { |seconds| @waits << seconds }
  end

  def test_returns_what_the_block_returns_without_waiting
    assert_equal :fertig, AttoWbs::Retry.run { :fertig }
    assert_empty @waits
  end

  def test_two_deadlocks_in_a_row_are_tried_again_and_the_third_attempt_counts
    calls = 0
    result = AttoWbs::Retry.run do
      calls += 1
      raise ActiveRecord::Deadlocked, 'Deadlock found when trying to get lock' if calls < 3

      "Anlauf #{calls}"
    end
    assert_equal 'Anlauf 3', result
    assert_equal AttoWbs::Retry::PAUSES.first(2), @waits
  end

  def test_a_row_someone_else_just_made_is_tried_again
    calls = 0
    AttoWbs::Retry.run do
      calls += 1
      raise ActiveRecord::RecordNotUnique, 'doppelt' if calls == 1
    end
    assert_equal 2, calls
  end

  def test_gives_up_after_the_last_attempt_and_raises_the_error_of_the_database
    calls = 0
    error = assert_raises(ActiveRecord::Deadlocked) do
      AttoWbs::Retry.run do
        calls += 1
        raise ActiveRecord::Deadlocked, "Deadlock Nummer #{calls}"
      end
    end
    assert_equal AttoWbs::Retry::ATTEMPTS, calls
    assert_equal "Deadlock Nummer #{calls}", error.message
    assert_equal AttoWbs::Retry::PAUSES, @waits
  end

  # Klein und begrenzt: mehr als eine Wiederholung, aber kein Dauerlauf – und alle Pausen zusammen
  # bleiben weit unter einer Sekunde, auch mit der Streuung nach oben.
  def test_the_attempts_are_few_and_the_pauses_short_and_growing
    pauses = AttoWbs::Retry::PAUSES
    assert_equal pauses.size + 1, AttoWbs::Retry::ATTEMPTS
    assert_includes 3..5, AttoWbs::Retry::ATTEMPTS
    assert_equal pauses.sort, pauses
    assert_equal pauses.uniq, pauses
    assert_operator pauses.first, :>, 0
    assert_operator pauses.sum * AttoWbs::Retry::SPREAD.last, :<, 0.5
  end

  # Was kein Deadlock und keine doppelte Zeile ist, löst sich durch Warten nicht: Es wird nicht wiederholt.
  def test_other_errors_are_not_tried_again
    [ActiveRecord::LockWaitTimeout, ActiveRecord::StatementInvalid, ActiveRecord::RecordInvalid, RuntimeError].each do |error|
      calls = 0
      assert_raises(error) do
        AttoWbs::Retry.run do
          calls += 1
          raise error
        end
      end
      assert_equal 1, calls, error.name
    end
    assert_empty @waits
  end

  # MariaDB (REPEATABLE READ mit innodb_snapshot_isolation, Vorgabe ab 11.6) nimmt eine Anweisung zurück,
  # deren Zeile ein anderer seit dem ersten Lesen dieser Transaktion geändert hat: Fehler 1020 „Record has
  # changed since last read“. Rails kennt dafür keine eigene Klasse. Von vorn gelesen, gelingt es.
  def test_a_row_changed_since_it_was_read_is_tried_again
    [:error_number, :error_code].each do |reader| # mysql2 und trilogy nennen die Nummer verschieden
      calls = 0
      result = AttoWbs::Retry.run do
        calls += 1
        raise statement_invalid(reader, 1020) if calls < 3

        "Anlauf #{calls}"
      end
      assert_equal 'Anlauf 3', result, reader
    end
  end

  def test_a_row_that_keeps_changing_gives_up_after_the_last_attempt
    calls = 0
    error = assert_raises(ActiveRecord::StatementInvalid) do
      AttoWbs::Retry.run do
        calls += 1
        raise statement_invalid(:error_number, 1020)
      end
    end
    assert_equal AttoWbs::Retry::ATTEMPTS, calls
    assert_match(/Record has changed/, error.message)
  end

  # Andere Fehler der Datenbank mit einer Nummer – etwa die abgelaufene Wartezeit auf eine Sperre (1205)
  # oder ein Syntaxfehler (1064) – werden nicht wiederholt.
  def test_other_numbered_errors_of_the_database_are_not_tried_again
    [1205, 1064].each do |number|
      calls = 0
      assert_raises(ActiveRecord::StatementInvalid) do
        AttoWbs::Retry.run do
          calls += 1
          raise statement_invalid(:error_number, number)
        end
      end
      assert_equal 1, calls, number
    end
    assert_empty @waits
  end

  # Die Pause streut nach oben, damit zwei, die sich gerade im Weg standen, nicht im Gleichschritt
  # wiederkommen; kürzer als verlangt wird sie nie.
  def test_the_pause_is_spread_but_never_shorter_than_asked
    AttoWbs::Retry.unstub(:wait)
    slept = []
    AttoWbs::Retry.stubs(:sleep).with { |seconds| slept << seconds }
    20.times { AttoWbs::Retry.wait(0.1) }
    assert(slept.all? { |seconds| seconds >= 0.1 && seconds <= 0.1 * AttoWbs::Retry::SPREAD.last }, slept.inspect)
    assert_operator slept.uniq.size, :>, 1
  end

  private

  # Ein Fehler, wie Rails ihn aus dem Fehler des Datenbank-Treibers macht: StatementInvalid, dessen
  # Ursache die Nummer der Datenbank trägt.
  def statement_invalid(reader, number)
    driver = Class.new(StandardError) { attr_accessor :error_number, :error_code }.new('Record has changed since last read')
    driver.public_send("#{reader}=", number)
    begin
      begin
        raise driver
      rescue StandardError
        raise ActiveRecord::StatementInvalid, "Mysql2::Error: #{driver.message} in table 'atto_wbs_nodes'"
      end
    rescue ActiveRecord::StatementInvalid => e
      e
    end
  end
end
