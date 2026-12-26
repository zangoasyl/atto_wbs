# frozen_string_literal: true

Rails.application.routes.draw do
  scope 'projects/:project_id' do
    get 'atto_wbs', to: 'atto_wbs#show', as: :project_atto_wbs
    get 'atto_wbs/data', to: 'atto_wbs#data', as: :data_project_atto_wbs
    get 'atto_wbs/token', to: 'atto_wbs#token', as: :token_project_atto_wbs
    get 'atto_wbs/details', to: 'atto_wbs#details', as: :details_project_atto_wbs
    get 'atto_wbs/query', to: 'atto_wbs#query', as: :query_project_atto_wbs
    post 'atto_wbs/apply', to: 'atto_wbs#apply', as: :apply_project_atto_wbs
    post 'atto_wbs/settle', to: 'atto_wbs#settle', as: :settle_project_atto_wbs
    post 'atto_wbs/comment', to: 'atto_wbs#comment', as: :comment_project_atto_wbs
  end
end
