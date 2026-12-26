# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Redmine kann unter einem Unterpfad laufen (z. B. /redmine). Die Kartenseite
# muss ihre Adressen dann mit diesem Unterpfad ausgeben.
class AttoWbsSubUriTest < Redmine::IntegrationTest
  def test_urls_respect_sub_uri
    Project.find(1).enable_module!(:atto_wbs)
    Role.find(1).add_permission!(:view_atto_wbs)
    log_user('jsmith', 'jsmith')

    get '/projects/ecookbook/atto_wbs', env: { 'SCRIPT_NAME' => '/redmine' }

    assert_response :success
    assert_select 'div#atto-wbs[data-data-url=?]', '/redmine/projects/ecookbook/atto_wbs/data'
    assert_select 'div#atto-wbs[data-apply-url=?]', '/redmine/projects/ecookbook/atto_wbs/apply'
    assert_select 'div#atto-wbs[data-settle-url=?]', '/redmine/projects/ecookbook/atto_wbs/settle'
  end
end
