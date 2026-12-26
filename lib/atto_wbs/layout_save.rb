# frozen_string_literal: true

module AttoWbs
  # Speichert die Anordnung einer Anfrage – Plätze, Astfarben und Symbole der Knoten (LayoutStore) und
  # die Rahmen (FrameStore) – ganz oder gar nicht: beides in einer Transaktion.
  #
  # Jedes für sich zu speichern hieße: Scheitert das zweite endgültig, ist das erste schon
  # festgeschrieben, und die Anfrage endet mit einem Fehler, der offenlässt, was gilt.
  #
  # Die Antwort (der Teil layout in der Antwort von apply) sagt, was in der Datenbank steht:
  #   { status: 'saved', saved:, rejected:, frames: { saved:, rejected:, created: } }
  #     Alles Angenommene ist gespeichert; was nicht passte, steht je Knoten und je Rahmen in rejected.
  #     frames gibt es nur, wenn die Anfrage Rahmen nannte.
  #   { status: 'rejected', reason: 'failed', error: Text }
  #     Das Speichern ist gescheitert, und die Datenbank hat es zurückgenommen: Von der Anordnung dieser
  #     Anfrage steht nichts darin, weder Knoten noch Rahmen. Der Fehler steht im Protokoll. Die Person
  #     kann noch einmal speichern.
  # Ein Fehler bleibt nur, was erst beim Festschreiben selbst scheitert, ohne dass die Datenbank sagt,
  # was gilt (die Verbindung reißt beim COMMIT): Dann weiß auch der Server nicht, ob gespeichert ist –
  # das sagt der Fehler 500, und die Karte sieht nach. Meldet die Datenbank beim Festschreiben dagegen,
  # dass sie die Transaktion zurückgenommen hat (Deadlock, Konflikt im Galera-Verbund), steht „nicht
  # gespeichert“ fest.
  #
  # Wiederholt wird wie bei jedem für sich (siehe Retry), jetzt beides zusammen: Nimmt die Datenbank
  # einen Anlauf zurück, beginnen Rahmen und Knoten von vorn und bauen ihr Ergebnis neu auf.
  #
  # Reihenfolge in der Transaktion: erst die Rahmen, dann die Knoten – bei jedem Speichern gleich, so
  # verklemmen sich zwei nicht über Kreuz zwischen den Tabellen. Die Sperren der Rahmen halten, bis auch
  # die Knoten geschrieben sind; wer zugleich denselben Rahmen ändert, wartet so lange.
  #
  # Jede Abfrage in dieser Transaktion soll sehen, was in ihrem Augenblick gespeichert ist: Welche Knoten in der
  # Karte liegen, wird nachgesehen, wenn die Rahmen gesperrt sind (FrameStore#put), und die Knoten werden mit dem
  # zusammengeführt, was dasteht, wenn die Rahmen geschrieben sind. Unter REPEATABLE READ (die Vorgabe von
  # MySQL/MariaDB) geht das nicht: Dort legt die erste Abfrage ohne Sperre den Stand für alle folgenden fest.
  # Darum läuft genau diese Transaktion immer unter READ COMMITTED (siehe transaction), gleich, wie die Datenbank
  # eingestellt ist.
  #
  # Aufgeräumt wird danach, wenn alles festgeschrieben ist (siehe LayoutStore#sweep, FrameStore#sweep).
  class LayoutSave
    # Führt den Block in der Transaktion aus, in der die Anordnung gespeichert wird: unter READ COMMITTED, auch wo
    # die Vorgabe der Verbindung eine andere ist. Die Stufe gilt nur für diese eine Transaktion; danach gilt
    # wieder die Vorgabe. Auf MySQL/MariaDB sperrt sie zudem keine Lücken zwischen Zeilen: Zwei, die an
    # verschiedenen Rahmen arbeiten, stehen einander nicht im Weg.
    # (READ COMMITTED verträgt sich auf MySQL/MariaDB nicht mit binlog_format=STATEMENT. Redmine verlangt es für
    # MySQL ohnehin; ROW und MIXED, die Vorgaben, gehen.)
    # Hat der Aufrufer schon eine Transaktion offen, ist dies ein eigener Abschnitt darin (Sicherungspunkt), und es
    # gilt deren Stufe: Scheitert ein Anlauf, nimmt er genau seine Zeilen zurück.
    def self.transaction(&)
      own = AttoWbsNode.with_connection do |connection|
        !connection.transaction_open? && connection.adapter_name.match?(/postg|mysql|trilogy/i)
      end
      AttoWbsNode.transaction(**(own ? { isolation: :read_committed } : { requires_new: true }), &)
    end

    # before_each: wird zu Beginn der Transaktion gerufen, bei jedem Anlauf (siehe SaveLog#once).
    def initialize(scope, user = User.current, before_each: nil)
      @layout = LayoutStore.new(scope, user)
      @frames = FrameStore.new(scope, user)
      @before_each = before_each
    end

    # nodes: { Schlüssel => Eintrag | nil } wie für LayoutStore#write; frames: { Schlüssel => Rahmen | nil }
    # wie für FrameStore#write oder nil, wenn die Anfrage keine Rahmen nennt.
    def call(nodes, frames)
      answer = save(nodes, frames)
      # Aufgeräumt wird bei jedem Speichern der Anordnung, auch wenn keine Rahmen mitkommen – aber nicht
      # nach einem Speichern, das die Datenbank gerade zurückgenommen hat.
      sweep if answer[:status] == 'saved'
      answer
    end

    private

    def save(nodes, frames)
      answer = nil
      written = false
      Retry.run do
        written = false
        self.class.transaction do
          @before_each&.call
          framed = frames && @frames.put(frames)
          answer = { status: 'saved' }.merge(@layout.put(nodes))
          answer[:frames] = framed if framed
          written = true
        end
      end
      answer
    rescue SaveLog::GivenUp
      raise
    rescue StandardError => e
      # Alles ist geschrieben, gescheitert ist erst das Festschreiben: Ob es gilt, steht nicht fest –
      # außer die Datenbank sagt selbst, dass sie die Transaktion zurückgenommen hat.
      raise if written && !e.is_a?(ActiveRecord::TransactionRollbackError)

      Rails.logger.error("attoWBS: Anordnung nicht gespeichert: #{e.class}: #{e.message}\n#{Array(e.backtrace).first(15).join("\n")}")
      { status: 'rejected', reason: 'failed', error: I18n.t('atto_wbs.errors.layout_failed') }
    end

    # Das Aufräumen ändert an der Antwort nichts mehr: Gespeichert ist gespeichert. Knoten und Rahmen
    # teilen sich die Obergrenze einer Anfrage (siehe Orphans).
    def sweep
      budget = Orphans::Budget.new
      @layout.sweep(budget)
      @frames.sweep(budget)
    rescue StandardError => e
      Rails.logger.warn("attoWBS: Aufräumen abgebrochen: #{e.class}: #{e.message}")
    end
  end
end
