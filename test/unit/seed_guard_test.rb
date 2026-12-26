# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# dev/seed.rb setzt das Admin-Kennwort auf einen bekannten Wert. Es darf nur
# im Entwicklungssystem laufen.
class AttoWbsSeedGuardTest < ActiveSupport::TestCase
  def test_seed_refuses_to_run_outside_development
    before = User.find(1).hashed_password
    error = nil
    capture_io do
      error = assert_raises(SystemExit) { load File.expand_path('../../dev/seed.rb', __dir__) }
    end
    assert_not error.success?
    assert_equal before, User.find(1).hashed_password
  end
end
