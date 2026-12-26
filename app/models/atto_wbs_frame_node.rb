# frozen_string_literal: true

# Ein Knoten eines Rahmens: ein Ticket oder ein Projekt.
class AttoWbsFrameNode < ApplicationRecord
  # Schlüssel in der Karte: i<Ticket> oder p<Projekt>.
  def key
    "#{AttoWbsNode::KINDS.key(kind)}#{ref_id}"
  end
end
