# frozen_string_literal: true

module AttoWbs
  # Wiederholt ein Speichern der Anordnung oder der Rahmen, das die Datenbank zurückgenommen hat:
  # – als Opfer eines Deadlocks mit dem Speichern oder Aufräumen eines anderen,
  # – weil zwei Personen im selben Augenblick dieselbe neue Zeile anlegen und die zweite an den
  #   eindeutigen Index stößt,
  # – weil ein anderer eine Zeile geändert hat, seit diese Transaktion sie gelesen hat: MariaDB meldet
  #   das unter REPEATABLE READ mit innodb_snapshot_isolation (Vorgabe ab 11.6) als Fehler 1020 „Record
  #   has changed since last read“. Rails hat dafür keine eigene Klasse.
  # Alles drei löst sich, sobald der andere fertig ist – darum noch einmal von vorn, nach einer kurzen,
  # wachsenden Pause. Nach dem letzten Anlauf gilt der Fehler der Datenbank.
  #
  # Alles andere wird nicht wiederholt – auch keine abgelaufene Wartezeit auf eine Sperre: Wer schon
  # so lange gewartet hat, wartet nicht noch dreimal.
  module Retry
    ERRORS = [ActiveRecord::RecordNotUnique, ActiveRecord::Deadlocked].freeze
    # Nummern der Datenbank (MySQL/MariaDB), die Rails nur als StatementInvalid weitergibt.
    NUMBERS = [1020].freeze # ER_CHECKREAD: Record has changed since last read
    # Sekunden vor dem zweiten, dritten und vierten Anlauf.
    PAUSES = [0.02, 0.05, 0.1].freeze
    ATTEMPTS = PAUSES.size + 1
    # Jede Pause streut bis um die Hälfte nach oben: Zwei, die sich gerade im Weg standen, kommen so
    # nicht im Gleichschritt wieder.
    SPREAD = (1.0..1.5)

    # Führt den Block aus und liefert, was er liefert. Der Block muss sich wiederholen lassen: Er
    # beginnt jedes Mal von vorn und baut sein Ergebnis neu auf.
    def self.run
      failed = 0
      begin
        yield
      rescue ActiveRecord::StatementInvalid => e
        pause = PAUSES[failed]
        raise if pause.nil? || !again?(e)

        failed += 1
        wait(pause)
        retry
      end
    end

    # Löst sich dieser Fehler, wenn man es noch einmal von vorn versucht?
    def self.again?(error)
      return true if ERRORS.any? { |kind| error.is_a?(kind) }

      NUMBERS.include?(number_of(error))
    end

    # Die Nummer, die MySQL/MariaDB dem Fehler gab: mysql2 nennt sie error_number, trilogy error_code.
    def self.number_of(error)
      cause = error.cause
      %i[error_number error_code].filter_map { |reader| cause.public_send(reader) if cause.respond_to?(reader) }.first
    end

    def self.wait(seconds)
      sleep(seconds * rand(SPREAD))
    end
  end
end
