# frozen_string_literal: true

module AttoWbs
  # Räumt verwaiste Zeilen der Anordnung und der Rahmen weg, ohne auf fremde Sperren zu warten.
  #
  # Aufgeräumt wird im Zuge eines Speicherns, das schon festgeschrieben ist; die Person wartet dabei
  # auf ihre Antwort. Eine einzelne Löschanweisung („DELETE … WHERE ref_id NOT IN (SELECT id FROM
  # issues)“) hielte sie auf: Sie wartet auf jede fremde Sperre, die ihr begegnet – auf PostgreSQL
  # ohne Ende, auf MySQL/MariaDB bis innodb_lock_wait_timeout (Vorgabe 50 s). Auf MySQL/MariaDB liest
  # eine Löschanweisung zudem auch ihre Unterabfrage sperrend und wartete deshalb schon, wenn jemand
  # gerade irgendein Ticket speichert.
  #
  # Darum zwei Schritte:
  # 1. Suchen ohne Sperre, mit einer gewöhnlichen Abfrage. Sie wartet auf niemanden und hält nichts
  #    fest. Findet sie nichts – der Regelfall –, ist das Aufräumen fertig, ohne eine Zeile gesperrt
  #    zu haben.
  # 2. Löschen, was frei ist: Die gefundenen Zeilen werden über ihren Schlüssel gesperrt, mit SKIP
  #    LOCKED – was ein anderer gerade festhält, bleibt liegen – und in derselben Transaktion gelöscht.
  #    Beim Sperren gilt die Bedingung der Suche noch einmal: Was inzwischen nicht mehr verwaist ist
  #    (ein Rahmen ohne Mitglied hat eines bekommen), bleibt.
  #
  # Ein Rahmen, den gerade jemand ändert, ist gesperrt (FrameStore#change sperrt seine Zeile zuerst)
  # und bleibt deshalb liegen, auch wenn er in diesem Augenblick kein Mitglied hat. Was liegen bleibt,
  # räumt das nächste Speichern weg.
  #
  # Ein Aufräumen hat eine Obergrenze (Budget, LIMIT): So viele Zeilen fasst es höchstens an, über alle
  # Tabellen einer Anfrage zusammen. Ist ein sehr großes Projekt gelöscht worden, räumt jedes Speichern
  # eine Portion weg, bis nichts mehr verwaist ist – statt dass eine einzige Anfrage alles auf einmal
  # löscht und ihre Antwort so lange wartet. Gesucht wird ohne Reihenfolge; was eine Anfrage findet und
  # nicht löscht, weil ein anderer es sperrt, findet eine spätere wieder.
  #
  # SKIP LOCKED kennen PostgreSQL ab 9.5, MySQL ab 8.0 und MariaDB ab 10.6. Auf einer anderen Datenbank
  # wird nach der Suche ohne Sperrklausel gelöscht: Das wartet wie früher auf fremde Sperren, aber nur,
  # wenn es etwas aufzuräumen gibt. Eine Zeitgrenze der Verbindung wird nicht angefasst – es kann also
  # auch keine an ihr hängen bleiben.
  module Orphans
    # So viele Zeilen sperrt und löscht eine Transaktion höchstens.
    SLICE = 1_000
    # So viele verwaiste Zeilen fasst das Aufräumen einer Anfrage höchstens an (gemessen: rund 0,1 s auf
    # PostgreSQL und MariaDB; 50.000 auf einmal kosteten über eine Sekunde).
    LIMIT = 5_000

    # Was ein Aufräumen noch anfassen darf. Alle Suchen einer Anfrage teilen sich einen solchen Rahmen.
    class Budget
      # So viele Zeilen sind noch frei.
      attr_reader :left

      def initialize(rows = LIMIT)
        @left = rows
      end

      def spend(rows)
        @left -= rows
      end
    end

    # Die Zeilen der Relation, deren Spalte column auf keine Zeile von target zeigt (dessen Spalte key).
    # Gefragt wird mit NOT EXISTS: „NOT IN (SELECT id FROM issues)“ rechnet PostgreSQL nur schnell,
    # solange alle Nummern in seinen Arbeitsspeicher passen (bei den Vorgaben rund 260.000 Tickets);
    # darüber dauert dieselbe Abfrage zig Sekunden.
    def self.without(relation, column, target, key = :id)
      relation.where.not(target.unscoped.where(target.arel_table[key].eq(relation.arel_table[column])).arel.exists)
    end

    # Löscht die Zeilen der Relation, die gerade niemand anderes sperrt, und liefert ihre Zahl. Gesucht
    # werden höchstens so viele, wie budget noch frei hat; jede gefundene Zeile zählt, auch wenn sie
    # gesperrt ist und liegen bleibt. Ist nichts mehr frei, wird nicht einmal gesucht.
    def self.delete(relation, slice: SLICE, budget: Budget.new)
      return 0 unless budget.left.positive?

      model = relation.klass
      skip = model.with_connection { |connection| skip_locked?(connection) }
      found = relation.limit(budget.left).pluck(:id)
      budget.spend(found.size)
      found.each_slice(slice).sum do |ids|
        rows = relation.where(id: ids)
        next rows.delete_all unless skip

        model.transaction(requires_new: true) do
          free = rows.lock('FOR UPDATE SKIP LOCKED').pluck(:id)
          free.empty? ? 0 : model.where(id: free).delete_all
        end
      end
    end

    # Kennt diese Datenbank „FOR UPDATE SKIP LOCKED“?
    def self.skip_locked?(connection)
      case connection.adapter_name
      when /postg/i then true # Rails verlangt ohnehin PostgreSQL ab 9.5
      when /mysql|trilogy/i then connection.database_version >= (connection.mariadb? ? '10.6' : '8.0.1')
      else false
      end
    end
  end
end
