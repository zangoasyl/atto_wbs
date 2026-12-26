# frozen_string_literal: true

# Anordnung der Karte: eine Zeile je Ticket oder Projekt. Die Zeile gilt für
# den Knoten unter dem Elternknoten parent_key, in jeder Karte gleich.
class CreateAttoWbsNodes < ActiveRecord::Migration[7.2]
  def change
    create_table :atto_wbs_nodes do |t|
      t.string :kind, limit: 10, null: false # 'issue' oder 'project'
      t.integer :ref_id, null: false
      t.string :parent_key, limit: 20, null: false
      # Freie Position: Abstand zum Elternknoten in Wuchsrichtung und
      # senkrechter Abstand der Mitten. limit 53 = doppelte Genauigkeit auch
      # auf MySQL/MariaDB (einfache rundet auf sechs Stellen).
      t.float :along, limit: 53
      t.float :dy, limit: 53
      t.string :side, limit: 1 # 'L' oder 'R', nur für Kinder der Kartenwurzel
      t.integer :rank # Platz unter den Geschwistern
      t.integer :updated_by_id
      t.datetime :updated_on, null: false
    end
    add_index :atto_wbs_nodes, [:kind, :ref_id], unique: true
  end
end
