# frozen_string_literal: true

# Ein beschrifteter, farbiger Rahmen der Karte (siehe AttoWbs::FrameStore).
class AttoWbsFrame < ApplicationRecord
  belongs_to :updated_by, class_name: 'User', optional: true
end
