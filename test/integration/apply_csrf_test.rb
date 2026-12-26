# frozen_string_literal: true

require File.expand_path('../test_helper', __dir__)

# Der Speicher-Endpunkt hängt an der Sitzung. Er muss deshalb das
# CSRF-Token verlangen, das die Kartenseite mitliefert.
class AttoWbsApplyCsrfTest < Redmine::IntegrationTest
  include AttoWbsTestHelper

  PATH = '/projects/ecookbook/atto_wbs/apply'
  SETTLE = '/projects/ecookbook/atto_wbs/settle'
  SAVE = '{"save":"a1b2c3d4-0000-4000-8000-000000000001"}'

  def setup
    Project.find(1).enable_module!(:atto_wbs)
    Role.find(1).add_permission!(:view_atto_wbs)
    log_user('jsmith', 'jsmith')
    ActionController::Base.allow_forgery_protection = true
  end

  def teardown
    ActionController::Base.allow_forgery_protection = false
  end

  def body(extra = {})
    { save: SecureRandom.uuid, changes: [{ op: 'update', id: 1, base: { subject: 'Cannot print recipes' }, attrs: { subject: 'X' } }] }
      .merge(extra).to_json
  end

  def headers(extra = {})
    { 'CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json' }.merge(extra)
  end

  def test_apply_without_csrf_token_is_refused
    post PATH, params: body, headers: headers
    assert_response 422
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_apply_with_token_from_the_map_page_succeeds
    get '/projects/ecookbook/atto_wbs'
    token = css_select('meta[name="csrf-token"]').first['content']
    post PATH, params: body, headers: headers('HTTP_X_CSRF_TOKEN' => token)
    assert_response :success
    assert_equal 'updated', JSON.parse(response.body)['results'].first['status']
    assert_equal 'X', Issue.find(1).subject
  end

  # settle erklärt ein Speichern für ungültig – das darf eine fremde Seite nicht auslösen. Es gilt dasselbe wie für apply.
  def test_settle_without_csrf_token_is_refused
    post SETTLE, params: SAVE, headers: headers
    assert_response 422
    assert_equal 0, AttoWbsSave.noted.count
  end

  def test_settle_with_token_from_the_map_page_succeeds
    saves_noted_since(1.year.ago)
    get '/projects/ecookbook/atto_wbs'
    token = css_select('meta[name="csrf-token"]').first['content']
    post SETTLE, params: SAVE, headers: headers('HTTP_X_CSRF_TOKEN' => token)
    assert_response :success
    assert_equal 'void', JSON.parse(response.body)['state']
  end

  def test_settle_with_format_json_in_the_address_ignores_the_session
    post "#{SETTLE}.json", params: SAVE, headers: headers
    assert_response :unauthorized
    assert_equal 0, AttoWbsSave.noted.count
  end

  # Mit format=json behandelt Redmine die Anfrage als API-Aufruf: kein
  # CSRF-Token nötig, dafür zählt die Sitzung nicht. Die Anfrage läuft dann
  # als Gast und darf nichts ändern.
  def test_apply_with_format_json_in_the_address_ignores_the_session
    post "#{PATH}.json", params: body, headers: headers
    assert_response :unauthorized
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end

  def test_apply_with_format_json_in_the_body_ignores_the_session
    post PATH, params: body(format: 'json'), headers: headers
    assert_response :unauthorized
    assert_equal 'Cannot print recipes', Issue.find(1).subject
  end
end
