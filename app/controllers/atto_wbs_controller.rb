# frozen_string_literal: true

# Kartenseite und JSON-Endpunkte von attoWBS.
class AttoWbsController < ApplicationController
  # Mehr Änderungen nimmt ein Speichervorgang nicht an.
  MAX_CHANGES = 1000
  # Mehr Knoten nimmt eine Anordnungs-Änderung nicht an.
  MAX_LAYOUT_NODES = 5000
  COMMENT_STATUS = { invalid: 422, forbidden: 403, gone: 404 }.freeze

  menu_item :atto_wbs
  before_action :find_project_by_project_id, :authorize
  # Für Redmines Textformatierung und die Verlaufstexte in details.
  helper :issues, :custom_fields, :journals

  def show
    @js_translations = js_translations
  end

  # Projektbaum, Tickets und Auswahllisten der Karte.
  #
  # Mit settle=1 sieht die Karte nach einem Speichern nach, dessen Ausgang sie
  # nicht kennt (die Antwort kam nicht an). Läuft dann noch ein apply derselben
  # Person in diesem Projekt, wäre der Stand halb angewandt: Statt seiner kommt
  # { busy: true }, und die Karte fragt später noch einmal (siehe
  # AttoWbs::ApplyLock). Ohne settle=1 kommt immer der Stand. So fragen Bündel
  # bis 1.1.2 und wer die Kennung seines Speicherns nicht (mehr) hat; genauer
  # antwortet settle.
  def data
    response.headers['Cache-Control'] = 'no-store'
    return render json: { busy: true } if params[:settle] == '1' && AttoWbs::ApplyLock.held?(@project, User.current)

    render json: AttoWbs::TreeBuilder.new(@project, User.current).call
  end

  # Das Token, mit dem der Browser Änderungen schicken darf. Die Karte holt es
  # vor jedem Speichern frisch: Nach einer neuen Anmeldung (im zweiten Tab)
  # gilt das Token der geladenen Seite nicht mehr, und eine Anfrage mit
  # veraltetem Token würde die neue Sitzung gleich wieder abmelden.
  def token
    response.headers['Cache-Control'] = 'no-store'
    render json: { token: form_authenticity_token }
  end

  # Was die gewählten Tickets gerade erlauben, dazu Beschreibung,
  # benutzerdefinierte Felder und auf Wunsch der Verlauf. Die Karte fragt
  # das erst, wenn jemand ein Ticket bearbeitet oder die Seitenleiste öffnet.
  #
  # Mit state=1 kommt je Ticket auch sein Stand mit (state), wie ihn data in
  # issues[] führt: Damit sieht die Karte nach einem Speichern mit offenem
  # Ausgang nach, ob eine Änderung an einem Ticket angekommen ist, das ihr
  # Stand nicht lädt (über der Ladegrenze: ein erledigtes). Ohne state=1
  # bleibt die Antwort, wie sie war.
  def details
    wanted = details_request
    unless wanted
      return render json: { error: I18n.t('atto_wbs.errors.invalid_details', max: AttoWbs::IssueDetails::MAX_ISSUES) },
                    status: 422
    end

    response.headers['Cache-Control'] = 'no-store'
    scope = AttoWbs::MapScope.new(@project, User.current)
    render json: AttoWbs::IssueDetails.new(scope, User.current, view_context).call(**wanted)
  end

  # Wendet die gesammelten Änderungen der Karte an. Antwortet immer mit einem
  # Ergebnis je Änderung; ob eine Änderung erlaubt ist, prüft der
  # ChangeApplier mit Redmines Ticket-Rechten. Kommt eine Anordnung mit
  # (layout), wird sie danach gespeichert – das braucht ein eigenes Recht und
  # hält die Ticket-Änderungen nicht auf. Die Antwort bringt den neuen Stand
  # der Karte gleich mit (data), damit der Browser nach dem Speichern nicht
  # auf einen zweiten Abruf angewiesen ist.
  #
  # Solange gespeichert wird, gilt für diese Person in diesem Projekt „der
  # Server arbeitet noch“ (AttoWbs::ApplyLock, siehe data). Das Lesen des
  # neuen Stands gehört nicht mehr dazu: Dann ist alles gespeichert.
  #
  # Trägt die Anfrage eine Kennung (save), merkt sich der Server unter ihr, was
  # aus dem Speichern wurde (AttoWbs::SaveLog, siehe settle). Jede Kennung gilt
  # einmal: Hat die Karte schon nachgesehen oder kam die Anfrage doppelt an,
  # wird nichts angewandt (409). Ohne Kennung sendet nur eine Seite, die seit
  # einer Fassung bis 1.1.2 offen ist: Sie weiß nicht, ob ein anderer Tab ihre
  # Änderungen schon übernommen hat, und würde Neues doppelt anlegen. Sie
  # bekommt eine Absage (422), zeigt deren Text und behält ihre Änderungen.
  #
  # Ein Speichern kann auch mittendrin enden: Die Karte sah nach und bekam
  # „abgebrochen“ zur Antwort (danach ändert es nichts mehr), oder die
  # Verbindung zur Datenbank riss beim Festschreiben. Dann kann ein Teil
  # gespeichert sein; die Antwort (409, given_up) sagt das.
  def apply
    wanted = requested
    unless wanted
      limits = { max: MAX_CHANGES, nodes: MAX_LAYOUT_NODES, frames: AttoWbs::FrameStore::MAX_FRAMES }
      return render json: { error: I18n.t('atto_wbs.errors.invalid_request', **limits) }, status: 422
    end

    response.headers['Cache-Control'] = 'no-store'
    return render json: { error: I18n.t('atto_wbs.errors.outdated_save') }, status: 422 unless wanted[:save]

    answer = AttoWbs::ApplyLock.hold(@project, User.current) do |place|
      save_log(wanted[:save]).once(place) { |before_each| apply_wanted(wanted, before_each) }
    end
    AttoWbs::SaveLog.sweep
    render json: answer.merge(data: AttoWbs::TreeBuilder.new(@project, User.current).call)
  rescue AttoWbs::SaveLog::Taken => e
    refuse_save(e.reason)
  rescue AttoWbs::SaveLog::GivenUp, AttoWbs::Commit::Uncertain
    refuse_save('given_up')
  end

  # Was wurde aus dem Speichern mit der Kennung save, dessen Antwort nicht ankam?
  #   { state: 'busy' }            Es läuft noch.
  #   { state: 'void', data: }     Der Server hatte es nicht begonnen und führt es auch nicht mehr aus:
  #                                Nichts davon ist gespeichert.
  #   { state: 'done', answer: { results:, layout: | nil }, data: }   Es ist fertig, das war die Antwort.
  #   { state: 'unknown', data:, made: }  Begonnen und abgebrochen; ein Teil kann gespeichert sein.
  # data ist der Stand der Karte, gelesen, nachdem der Ausgang feststand.
  #
  # sent (freiwillig) nennt now des Stands, von dem aus gesendet wurde. Daran
  # erkennt der Server, ob er von diesem Speichern überhaupt wissen kann
  # (AttoWbs::SaveLog#settle); sonst antwortet er 'unknown' statt 'void'.
  # issue_mark (freiwillig) ist die Marke desselben Stands. Nur mit ihr kommt
  # made: die seither von dieser Person angelegten Tickets, in der Form von
  # issues[] und auch die, die die Karte nicht lädt (TreeBuilder#made_since).
  def settle
    save, sent, mark = settle_request
    return render json: { error: I18n.t('atto_wbs.errors.invalid_settle') }, status: 422 unless save

    response.headers['Cache-Control'] = 'no-store'
    log = save_log(save)
    outcome = log.settle(*sent)
    if outcome[:state] != 'busy'
      tree = AttoWbs::TreeBuilder.new(@project, User.current)
      if outcome[:state] == 'unknown' && mark
        outcome[:made] = tree.made_since(mark, [User.current.id, log.sender_id].compact.uniq, limit: MAX_CHANGES)
      end
      outcome[:data] = tree.call
    end
    render json: outcome
  end

  # Legt einen Kommentar an einem Ticket der Karte an – sofort, unabhängig
  # von „Speichern“. Ob die Person das darf, prüft der Commenter mit Redmines
  # Recht für Kommentare.
  def comment
    wanted = comment_request
    return render json: { error: I18n.t('atto_wbs.errors.invalid_comment') }, status: 422 unless wanted

    response.headers['Cache-Control'] = 'no-store'
    scope = AttoWbs::MapScope.new(@project, User.current)
    status, issue, journal, previous = AttoWbs::Commenter.new(scope, User.current, controller: self).call(*wanted)
    return render json: { error: issue }, status: COMMENT_STATUS.fetch(status) unless status == :ok

    render json: { issue: { id: issue.id, updated_on: issue.updated_on.utc.iso8601, previous_on: previous&.utc&.iso8601 },
                   journal: AttoWbs::IssueDetails.new(scope, User.current, view_context).journal_hash(journal) }
  rescue AttoWbs::Commit::Uncertain
    # Ob der Kommentar gespeichert ist, steht nicht fest (siehe AttoWbs::Commit). Status 500: Die Karte wertet jeden
    # Fehler des Servers als offen und rät nachzusehen.
    render json: { error: I18n.t('atto_wbs.errors.comment_uncertain') }, status: 500
  end

  # Welche Tickets der Karte eine gespeicherte Redmine-Abfrage erfüllt
  # (Filter „Abfrage“). Unbekannte, fremde und nicht sichtbare Abfragen gibt
  # es für die Karte nicht.
  def query
    response.headers['Cache-Control'] = 'no-store'
    id = params[:id].is_a?(String) ? params[:id] : nil
    ids = AttoWbs::QueryFilter.new(@project, User.current).ids(id)
    render json: { id: id.to_i, ids: ids }
  rescue ActiveRecord::RecordNotFound
    render json: { error: I18n.t('atto_wbs.errors.query_not_found') }, status: 404
  rescue AttoWbs::QueryFilter::Invalid => e
    render json: { error: I18n.t('atto_wbs.errors.query_invalid', message: e.message) }, status: 422
  end

  private

  # { id: Nummer, notes: Text } → [id, notes] oder nil.
  def comment_request
    payload = JSON.parse(request.raw_post)
    return nil unless payload.is_a?(Hash) && payload['id'].is_a?(Integer) && payload['notes'].is_a?(String)

    [payload['id'], payload['notes']]
  rescue JSON::ParserError
    nil
  end

  # { save: Kennung, sent: Zeit, issue_mark: Nummer } → [Kennung, [Zeit] oder [], Nummer oder nil]; sonst nil.
  def settle_request
    payload = JSON.parse(request.raw_post)
    return nil unless payload.is_a?(Hash) && AttoWbs::SaveLog.token?(payload['save'])

    mark = payload['issue_mark']
    [payload['save'], payload.values_at(*(%w[sent] & payload.keys)), (mark if mark.is_a?(Integer) && mark.between?(0, AttoWbs::SeenCheck::MAX_MARK))]
  rescue JSON::ParserError
    nil
  end

  def refuse_save(reason)
    render json: { error: I18n.t("atto_wbs.errors.save_#{reason}"), reason: reason }, status: 409
  end

  def save_log(save)
    AttoWbs::SaveLog.new(@project, User.current, save)
  end

  # Führt ein Speichern aus und liefert seine Antwort (ohne den neuen Stand).
  # before_each: siehe AttoWbs::SaveLog#once.
  def apply_wanted(wanted, before_each = nil)
    applier = AttoWbs::ChangeApplier.new(@project, User.current, controller: self, before_each: before_each)
    saved = { results: applier.call(wanted[:changes]) }
    saved[:layout] = save_layout(wanted[:layout], before_each) if wanted[:layout]
    saved
  end

  # Liest den Körper selbst, damit leere Listen und null genau so ankommen,
  # wie der Browser sie geschickt hat. Liefert { changes:, layout: { nodes:,
  # frames: } | nil, save: Kennung | nil } oder nil.
  def requested
    payload = JSON.parse(request.raw_post)
    return nil unless payload.is_a?(Hash)

    changes = payload['changes']
    save = payload['save']
    return nil unless changes.is_a?(Array) && changes.size <= MAX_CHANGES
    return nil if payload.key?('save') && !AttoWbs::SaveLog.token?(save)
    return { changes: changes, layout: nil, save: save } unless payload.key?('layout')

    nodes = payload['layout']['nodes'] if payload['layout'].is_a?(Hash)
    return nil unless nodes.is_a?(Hash) && nodes.size <= MAX_LAYOUT_NODES

    frames = payload['layout']['frames']
    return nil unless frames.nil? || (frames.is_a?(Hash) && frames.size <= AttoWbs::FrameStore::MAX_FRAMES)

    { changes: changes, layout: { nodes: nodes, frames: frames }, save: save }
  rescue JSON::ParserError
    nil
  end

  # ids=1,2,3 und new=<Projekt>:<Tracker>,… → { ids:, fresh:, history:, state: } oder nil.
  def details_request
    ids = number_list(params[:ids], /\A\d{1,9}\z/, AttoWbs::IssueDetails::MAX_ISSUES)
    fresh = number_list(params[:new], /\A\d{1,9}:\d{1,9}\z/, AttoWbs::IssueDetails::MAX_FRESH)
    return nil unless ids && fresh

    # Der Verlauf lädt je Ticket alle Einträge: Es gibt ihn nur für ein einzelnes Ticket.
    history = params[:history] == '1'
    return nil if history && ids.size > 1

    { ids: ids.map(&:to_i), fresh: fresh.map { |pair| pair.split(':').map(&:to_i) }, history: history,
      state: params[:state] == '1' }
  end

  def number_list(raw, pattern, max)
    return [] if raw.nil? || raw == ''
    return nil unless raw.is_a?(String)

    parts = raw.split(',', -1)
    parts if parts.size <= max && parts.all? { |part| part.match?(pattern) }
  end

  # Die Anordnung – Plätze, Astfarben, Symbole und Rahmen – darf speichern,
  # wer im geöffneten Projekt das Recht dazu hat; es gilt für alle Knoten der
  # Karte. layout: { nodes:, frames: } (frames nil, wenn keine mitkamen).
  # Gespeichert wird ganz oder gar nicht, und die Antwort sagt, was gilt (siehe AttoWbs::LayoutSave).
  def save_layout(layout, before_each = nil)
    unless User.current.allowed_to?(:edit_atto_wbs_layout, @project)
      return { status: 'rejected', error: I18n.t('atto_wbs.errors.layout_not_allowed') }
    end

    scope = AttoWbs::MapScope.new(@project, User.current)
    AttoWbs::LayoutSave.new(scope, User.current, before_each: before_each).call(layout[:nodes], layout[:frames])
  end

  # Redmine beantwortet JSON-Anfragen ohne Anmeldung mit 403, solange die
  # REST-Schnittstelle aus ist. Die Karte braucht 401, um „nicht mehr
  # angemeldet“ von „kein Recht“ zu unterscheiden.
  def require_login
    return true if User.current.logged?
    return super unless request.format.json?

    head :unauthorized
    false
  end

  # Texte für den Browser in der Sprache der Person; fehlende Einträge
  # kommen aus dem Englischen.
  def js_translations
    english = I18n.t('atto_wbs.js', locale: :en, default: {})
    current = I18n.t('atto_wbs.js', default: {})
    english.is_a?(Hash) && current.is_a?(Hash) ? english.deep_merge(current) : {}
  end
end
