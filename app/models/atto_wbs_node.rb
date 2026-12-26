# frozen_string_literal: true

# Gespeicherte Anordnung eines Knotens der Karte (siehe AttoWbs::LayoutStore).
class AttoWbsNode < ApplicationRecord
  KINDS = { 'i' => 'issue', 'p' => 'project' }.freeze

  belongs_to :updated_by, class_name: 'User', optional: true

  # Schlüssel in der Karte: i<Ticket> oder p<Projekt>.
  def key
    "#{KINDS.key(kind)}#{ref_id}"
  end
end
