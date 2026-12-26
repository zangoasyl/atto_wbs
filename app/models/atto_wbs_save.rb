# frozen_string_literal: true

# Ein Speichern der Karte und was daraus wurde (siehe AttoWbs::SaveLog).
class AttoWbsSave < ApplicationRecord
  # Eine Zeile ist kein Speichern: An ihr steht, seit wann es die Tabelle gibt (begun_at). Die Migration legt sie an.
  # Ihre Kennung ist zu kurz, als dass ein Browser sie schicken könnte.
  MARKER = { project_id: 0, token: 'seit' }.freeze

  belongs_to :user, optional: true

  scope :noted, -> { where.not(MARKER) }

  # Seit wann es die Tabelle gibt, in Sekunden seit 1970; nil, wenn die Angabe fehlt.
  def self.since
    uncached { where(MARKER).pick(:begun_at) }
  end
end
