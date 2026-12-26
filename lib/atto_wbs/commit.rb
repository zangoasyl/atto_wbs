# frozen_string_literal: true

module AttoWbs
  # Speichert etwas an Redmines Tickets und sagt danach die Wahrheit darüber, ob es gespeichert ist – auch wenn
  # erst nach dem Festschreiben etwas scheitert.
  #
  # Redmine benachrichtigt, trägt Beobachter ein und vermerkt die Unteraufgabe am Oberticket, wenn das Ticket schon
  # festgeschrieben ist (after_commit). Ein Fehler dabei – die Warteschlange für Mails ist nicht erreichbar – kommt
  # aus demselben Aufruf wie einer beim Speichern. Hielte man ihn dafür, hieße es „abgelehnt“, und die Karte sendete
  # die Änderung noch einmal; ein veralteter Stand (StaleObjectError) würde sogar gleich hier wiederholt: Das Ticket
  # stünde doppelt da. Darum zählt, wie die Transaktion geendet hat:
  #   zurückgenommen   Nichts ist gespeichert: Der Fehler geht weiter.
  #   festgeschrieben  Es ist gespeichert, und dabei bleibt es: Der Fehler steht nur im Protokoll.
  #   weder noch       Beim Festschreiben selbst riss die Verbindung, oder die Antwort der Datenbank kam zu spät
  #                    (read_timeout in database.yml; Rails hält das für zurückgenommen). Niemand hier weiß, ob es
  #                    gilt: Uncertain.
  module Commit
    # Ob gespeichert ist, steht nicht fest.
    class Uncertain < StandardError; end

    # Führt den Block in einer eigenen Transaktion aus und liefert, was er liefert – oder nil, wenn er sie mit
    # ActiveRecord::Rollback zurücknimmt.
    def self.run
      value = state = nil
      finished = false
      Issue.transaction(requires_new: true) do
        state = Issue.with_connection { |connection| connection.current_transaction.state }
        value = yield
        intact!(state)
        finished = true
      end
      value
    rescue StandardError => e
      raise if !finished || (state.rolledback? && !e.is_a?(ActiveRecord::QueryAborted))

      log(e, state.committed? ? 'Gespeichert; danach gescheitert' : 'Ob gespeichert ist, steht nicht fest')
      raise Uncertain, "#{e.class}: #{e.message}" unless state.committed?

      value
    end

    # Lebt die Transaktion noch? Hat darin jemand – der Hook eines anderen Plugins – einen Fehler der Datenbank selbst
    # abgefangen, kann sie hin sein (auf PostgreSQL nach jedem Fehler, sonst nach einer Verklemmung), und das COMMIT
    # nähme sie ohne ein Wort zurück. Auf PostgreSQL scheitert dann schon die einfachste Abfrage.
    def self.intact!(state)
      raise ActiveRecord::StatementInvalid, 'Die Datenbank hat die Transaktion schon zurückgenommen' if state.invalidated?

      Issue.with_connection { |connection| connection.execute('SELECT 1') }
    end

    def self.log(error, what)
      Rails.logger.error("attoWBS: #{what}: #{error.class}: #{error.message}\n#{Array(error.backtrace).first(15).join("\n")}")
    end

    private_class_method :intact!
  end
end
