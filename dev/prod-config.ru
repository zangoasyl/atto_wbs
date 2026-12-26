# config.ru für dev/prod-check: Redmine unter einem Unterpfad (RAILS_RELATIVE_URL_ROOT),
# wie es ein vorgeschalteter Webserver oder Passenger einrichten würde.
require_relative 'config/environment'

map(ENV['RAILS_RELATIVE_URL_ROOT'].to_s.empty? ? '/' : ENV['RAILS_RELATIVE_URL_ROOT']) do
  run Rails.application
end
