# frozen_string_literal: true

# Was aus einem Speichern wurde: eine Zeile je Kennung, die der Browser einer Speicher-Anfrage gibt (siehe
# AttoWbs::SaveLog). Mit ihr erfährt die Karte nach einer verlorenen Antwort, wie das Speichern ausging, und
# ein Speichern, das der Server noch nicht begonnen hat, lässt sich für ungültig erklären.
class CreateAttoWbsSaves < ActiveRecord::Migration[7.2]
  def change
    create_table :atto_wbs_saves do |t|
      t.integer :project_id, null: false
      t.integer :user_id, null: false
      # Die Kennung (16 bis 64 Zeichen aus A–Z, a–z, 0–9 und „-“). Groß und klein zählt – auf MySQL/MariaDB
      # nur mit einer binären Sortierung.
      t.string :token, limit: 64, null: false, **exact
      t.string :state, limit: 10, null: false # 'started', 'done', 'aborted' oder 'void' ('marker': siehe unten)
      # Auf welchem Datenbank-Server die Sperre dieses Speicherns liegt; leer: Es hat keine.
      t.string :place, limit: 300
      # Wann die Zeile entstand, in Sekunden seit 1970 (UTC). Keine Datumsspalte: Redmine schreibt die in
      # Ortszeit, und in der doppelten Stunde am Ende der Sommerzeit wäre das Alter der Zeile zweideutig.
      t.bigint :begun_at, null: false
      # Ebenso: das letzte Lebenszeichen des laufenden Speicherns.
      t.bigint :alive_at, null: false, default: 0
      # Die Antwort des Speicherns als JSON. Die Grenze macht daraus auf MySQL/MariaDB MEDIUMTEXT (16 MB): TEXT
      # fasst dort nur 64 KB, eine Antwort auf 1.000 Änderungen mit Meldungen ist größer.
      t.text :answer, limit: 16.megabytes - 1
    end
    # Dieser Index allein entscheidet, wer eine Kennung bekommt: das Speichern oder das Nachsehen.
    add_index :atto_wbs_saves, [:project_id, :token], unique: true
    add_index :atto_wbs_saves, :begun_at # fürs Aufräumen
    # Seit wann es die Tabelle gibt, steht in ihr selbst (AttoWbsSave::MARKER): Von früheren Speichern weiß sie
    # nichts. Mit der Tabelle verschwindet die Zeile, und mit einer neuen entsteht sie neu.
    reversible do |direction|
      direction.up do
        execute "INSERT INTO atto_wbs_saves (project_id, user_id, token, state, begun_at) VALUES (0, 0, 'seit', 'marker', #{Time.now.to_i})"
      end
    end
  end

  private

  def exact
    connection.adapter_name.match?(/mysql|trilogy/i) ? { collation: 'ascii_bin' } : {}
  end
end
