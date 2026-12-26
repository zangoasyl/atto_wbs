# frozen_string_literal: true

# Gestaltung der Karte: Astfarbe und Symbole je Knoten, dazu Rahmen um einen
# Ast oder eine Auswahl von Knoten. Alles gehört zur gemeinsamen Anordnung.
class AddDecorAndFrames < ActiveRecord::Migration[7.2]
  def change
    # Name der Astfarbe und Namen der Symbole (durch Komma getrennt). Beides
    # gilt für den Knoten selbst, unabhängig von parent_key; eine Zeile nur
    # mit Farbe oder Symbolen trägt parent_key ''.
    add_column :atto_wbs_nodes, :color, :string, limit: 12
    add_column :atto_wbs_nodes, :icons, :string, limit: 80

    create_table :atto_wbs_frames do |t|
      t.string :label, limit: 60, null: false, default: ''
      t.string :color, limit: 12, null: false
      t.string :kind, limit: 10, null: false # 'branch' (Ast) oder 'nodes' (Auswahl)
      t.integer :updated_by_id
      t.datetime :updated_on, null: false
    end

    # Die Knoten eines Rahmens: bei 'branch' genau einer, bei 'nodes' beliebig viele.
    create_table :atto_wbs_frame_nodes do |t|
      t.integer :frame_id, null: false
      t.string :kind, limit: 10, null: false # 'issue' oder 'project'
      t.integer :ref_id, null: false
    end
    add_index :atto_wbs_frame_nodes, [:frame_id, :kind, :ref_id], unique: true
    add_index :atto_wbs_frame_nodes, [:kind, :ref_id]
  end
end
