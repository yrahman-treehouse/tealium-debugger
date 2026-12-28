// ==UserScript==
// @name         Tealium event capture — Treehouse
// @namespace    treehouse.analytics
// @version      10.18
// @description  Logs every utag view/link event, every client-to-server Tealium beacon (i.gif, /event) AND the vendor pixels the tags fire (Meta, GA4, Google Ads, UET/Bing, Clarity, Awin, Reddit, Addrevenue, Thribee, Meta CAPI Gateway, OpenAI, Snapchat, TikTok, LinkedIn, Google Ad Manager, Dignify chat) — plus a discovery survey of any third-party tracking endpoint NOT in the catalogue, attributed to the script that fired it. On-screen field picker and JSON/CSV export, persists across page loads and tabs.
// @match        *://*.rentaroof.co.uk/*
// @match        *://*.huurwoningen.nl/*
// @match        *://*.huurwoningen.com/*
// @match        *://*.pararius.nl/*
// @match        *://*.pararius.com/*
// @match        *://*.immomiet.de/*
// @match        *://*.mietsy.de/*
// @match        *://*.toitpourtoi.fr/*
// @match        *://*.leadflow.rent/*
// @match        *://*.parariusoffice.nl/*
// @match        *://*.parariusoffice.com/*
// @run-at       document-start
// @grant        none
// @homepageURL  https://github.com/yrahman-treehouse/tealium-debugger
// @downloadURL  https://raw.githubusercontent.com/yrahman-treehouse/tealium-debugger/main/tampermonkey.user.js
// @updateURL    https://raw.githubusercontent.com/yrahman-treehouse/tealium-debugger/main/tampermonkey.user.js
// ==/UserScript==
// Updates: install from the raw URL above (not the github.com blob page, which
// serves HTML). Bump @version on every push or the update check finds nothing.
// Domains are inferred from the Tealium profile names (huurwoningen-nl -> huurwoningen.nl etc.).
// Leadflow (profile leadflow) runs on *.leadflow.rent; Pararius Office on *.parariusoffice.nl/.com and
// verhuren.huurwoningen.nl (already covered by *.huurwoningen.nl).
// Add or correct @match lines as needed — staging/acceptance hosts are not covered.
//
// You should not need to edit this file to change which attributes are shown.
// Use the Fields picker in the on-screen panel; it also takes custom keys.
//
// TWO SOURCES are captured, and each can be switched off in the panel:
//
//   udo  — calls into utag: utag.view / utag.link / utag.track. This is what the
//          site ASKED to be tracked.
//   net  — the requests utag then makes: Tealium's own collect layer (i.gif,
//          /event, the visitor-service lookups) AND the third-party pixels its
//          tags fire — Meta, GA4, Google Ads, Microsoft UET, Clarity, Awin,
//          Reddit, Addrevenue. This is what ACTUALLY left the browser, and to
//          whom.
//
// They are not redundant. Mapped attributes, consent gating and tag-level
// filtering all sit between the two, so an attribute can be present in the utag
// payload and absent from the beacon. Each beacon is linked back to the utag
// call that produced it and the difference is reported.
//
// A vendor pixel is shown as its own row type and is NEVER diffed against the
// utag payload: it carries the vendor's parameter names, not the UDO, so the
// two have no attributes in common and a diff would be pure noise. What it
// answers instead is "did this tag fire, to which account, with what event
// name, value and consent signal" — which is the question a tag audit asks.
(function () {
  'use strict';
  // Shown on the TAGS pill while the panel is open. Must equal @version in the
  // header: the Chrome extension has no GM_info to read it from, so it lives
  // here too, and extension/build.py (run on every PR) fails if they differ.
  var VERSION = '10.18';
  // ───────────────────────────────────────────────────────────────────────────
  // CATALOGUE — every attribute the picker offers.
  // Everything here is always CAPTURED; the picker controls what is DISPLAYED
  // and EXPORTED, so ticking a box later also reveals it on past captures.
  // ───────────────────────────────────────────────────────────────────────────
  var CATALOGUE = [
    { name: 'Event', keys: [
      'tealium_event', 'page_category', 'page_currency', 'brand',
      'page_country', 'page_language', 'ut.event', 'event', 'step_name',
      // Pararius Office (TealiumDataLayer.php): the Symfony route of the page.
      'page_route'
    ], labels: {
      'page_route': 'Symfony route name (Pararius Office)'
    }},
    { name: 'Interaction', keys: [
      'component_name', 'element_type', 'element_text',
      'interaction_id', 'interaction_type', 'destination_url',
      // Set by TealiumAdViewability.js on the ad_unit impression beacon, which
      // fires when GPT reports a slot as viewable (impressionViewable): the slot's
      // element id, e.g. hw-serp-…. The ad-unit path rides in element_text.
      'ad_slot',
      // Pararius Office component_engagement extras (assets/js/helpers/tealium.ts):
      // content_language is nl or en only; field_name names the field that failed.
      'content_language', 'field_name'
    ], labels: {
      'ad_slot': 'GPT slot id on the ad_unit viewable impression',
      'content_language': 'Language of the content acted on (nl / en)',
      'field_name': 'Form field the interaction is about'
    }},
    { name: 'Listing (ODP)', keys: [
      'odp.listing_id_short', 'odp.listing_id', 'odp.property', 'odp.title', 'odp.city',
      'odp.offer', 'odp.price_pcm', 'odp.price_pw', 'odp.rooms', 'odp.bedrooms',
      'odp.interior', 'odp.offered_since', 'odp.page_type',
      // OdpContext.php: listing_type is the OdpListingType enum (for_rent /
      // for_sale); price_sale is the asking price, only set on a for_sale
      // listing, next to the rental price_pcm / price_pw above.
      'odp.listing_type', 'odp.price_sale',
      // The property-detail block, from a live listing beacon. Unlabelled for the
      // same reason as the tenant profile: the names are the description.
      'odp.floor_space', 'odp.construction_type', 'odp.construction_year',
      'odp.upkeep', 'odp.energy_rating',
      // OdpContext.php: uppercased, spaces removed (1234AB). Also what the
      // ad_target.univeArea extension below reads.
      'odp.postal_code',
      // Not from the site: a Tealium extension in every web profile copies the
      // part of odp.listing_id before the first '-' into BOTH spellings. The
      // camelCase one is what the Meta, Snap and TikTok tags map (item_ids /
      // content_id); the snake_case one is the site-style twin above.
      'odp.listingIdShort',
      // The SERP-to-ODP handoff. A SERP card click stores its request id and
      // position in localStorage (th_serp_clicks); the ODP's inline utag_data
      // copies them here if that click is under 30 minutes old. Absent on an
      // ODP reached any other way, which is the point.
      'odp.serp_request_id', 'odp.serp_position', 'odp.serp_page_number',
      // Not from the site: a Tealium extension (huurwoningen and pararius
      // profiles only) sets it to 'true' when odp.postal_code's four digits fall
      // in a postcode range list hard-coded in that extension; absent otherwise.
      'ad_target.univeArea'
    ], labels: {
      'odp.listing_type':     'for_rent or for_sale',
      'odp.price_sale':       'Asking price (for_sale listings only)',
      'ad_target.univeArea':  'Postcode in Univé ad-target ranges (extension)',
      'odp.postal_code':      'Listing postcode, no spaces (1234AB)',
      'odp.listingIdShort':   'Short listing id (extension) → pixel item id',
      'odp.serp_request_id':  'serp.request_id of the SERP that led here',
      'odp.serp_position':    'Card position clicked on that SERP',
      'odp.serp_page_number': 'SERP page the card was on'
    }},
    { name: 'Search (SERP)', keys: [
      'serp.result.search_query', 'serp.result.property_results',
      'serp.result.sorting', 'serp.result.page_number', 'serp.result.view',
      // SerpContext.php puts the first two in the page's utag_data; the impression
      // beacon (SerpImpression.js, component search_results / interaction
      // impression) adds the other four, once per new request id. ranking_version
      // is only set when a ranking model ordered the results.
      'serp.request_id', 'serp.ranking_version',
      'serp.result.listing_ids', 'serp.result.agent_ids', 'listing_count',
      'serp.impression_trigger',
      // Not from the site: a Tealium extension in every web profile cuts the
      // location slug out of dom.pathname on a SERP, and the Meta, Snap and
      // TikTok tags send it as their search string (Search.search_string,
      // search_string, query). Kept here, next to serp.result.search_query, so
      // the two can be compared on the same hit.
      'serp_result.location',
      // Search type, applied filters and where the search is located, from the
      // SERP's utag_data. Meaning of the values not documented here, so no labels.
      'serp.result.type', 'serp.filters', 'serp.filter_count',
      'serp.location_level', 'serp.location.country',
      'serp.location.province', 'serp.location.city'
    ], labels: {
      'serp_result.location':    'Location slug (extension) → pixel search string',
      'serp.request_id':         'Result-set id; joins impression, click and ODP',
      'serp.ranking_version':    'Ranking model that ordered the results',
      'serp.result.listing_ids': 'Listing ids shown, comma-separated, in order',
      'serp.result.agent_ids':   'Agent id per shown listing, same order',
      'listing_count':           'Number of listing cards in the impression',
      'serp.impression_trigger': 'page_load or update (filter / page change)'
    }},
    { name: 'User', keys: [
      'logged_in', 'customer_id_sha256', 'customer_id', 'user_id', 'customer_type',
      'property_alerts_count', 'favourites_count', 'pets',
      'first_name_filled_in', 'last_name_filled_in',
      'telephone_number_filled_in', 'motivation_letter_filled_in',
      // The tenant-profile block, from a live pararius.com beacon. 'pets' was
      // already here and these are its siblings — the same rental-application
      // answers, sent on the same hits.
      //
      // Deliberately unlabelled: every one of them says what it is, and a label
      // invented for someone else's UDO would be a guess presented as fact.
      //
      // Worth knowing that they are here at all: income, age and employment
      // status are personal data, and this tool writes every captured attribute
      // to localStorage and into the CSV/JSON exports. Untick them if a capture
      // is going anywhere other than your own machine.
      'monthly_income', 'employment_status', 'guarantor', 'age',
      'current_housing_situation', 'preferred_living_situation',
      'number_of_tenants', 'preferred_rent_start_date', 'preferred_contract_period',
      // Strings 'true' / 'false', like on the websites. tracking_excluded is what
      // Tealium load rules and the Office JS helper gate on.
      'is_internal', 'tracking_excluded', 'user_role',
      // Who performed the event (front-end #23173): set in utag_data and on every
      // server-side event from a visitor request. human means no agent or
      // automation signal was found, not a proven person. name and source are
      // only present when there is evidence (Cloudflare category, webdriver, UA).
      'actor.type', 'actor.name', 'actor.source'
    ], labels: {
      'actor.type':        'Who did it: human / ai_agent / automation',
      'actor.name':        'Which agent or tool (chatgpt.com, webdriver…)',
      'actor.source':      'Evidence: cloudflare / client_automation / …',
      'is_internal':       'Staff login or admin (string true/false)',
      'tracking_excluded': 'Page excluded from tracking (string)',
      'user_role':         'anonymous / agent / private_landlord / admin'
    }},
    // Pararius Office only (crm apps/office, TealiumDataLayer.php). Set on every
    // tracked page for a signed-in user; brand is pararius_office there.
    { name: 'Pararius Office', keys: [
      'office_client_id', 'office_package', 'office_landlord_type', 'office_user_id'
    ], labels: {
      'office_client_id':     'Office client (account) id',
      'office_package':       'Client package (private, agent, …)',
      'office_landlord_type': 'Landlord type, private package only',
      'office_user_id':       'Office user id, never for guests'
    }},
    // 'labels' is optional and only worth filling in where the raw name does not
    // explain itself. The raw key is always shown alongside the label, because it
    // is the name you need when searching Tealium or the Network tab — the label
    // is an aid, never a replacement.
    { name: 'Reddit', keys: [
      'reddit.event_name', 'reddit.pixel_id',
      'cp._rdt_uuid', 'cp._rdt_cid', 'cp._rdt_em',
      // reddit_pixel_event_id_PageVisit and _PageVisit_43: one per firing tag, the
      // suffix being the tag UID. This is what the pixel sends as m.conversionId,
      // and what the Conversions API must echo for the two to deduplicate.
      'reddit_pixel_event_id_*'
    ], labels: {
      'reddit_pixel_event_id_*': 'Event id for pixel/CAPI dedupe (per tag)',
      'cp._rdt_uuid': 'Reddit visitor id cookie',
      'cp._rdt_cid':  'Reddit click id cookie',
      'cp._rdt_em':   'Reddit hashed email cookie'
    }},
    { name: 'Consent', keys: [
      'consent_decision', 'tci.consent_type', 'tci.event_id',
      'tci.purposes_with_consent_all', 'tci.purposes_with_consent_processed',
      'tci.purposes_with_consent_unprocessed',
      // The consent integration's queue markers. An event fired before the CMP
      // and utag were both ready is held back and replayed later, stamped with
      // one of these; the last three record why and in what state it was held.
      'tci.from_queue', 'tci.from_early_queue',
      'tci.early_queue_reason', 'tci.is_ready', 'tci.is_loading',
      'google_ad_storage_consent', 'google_ad_user_data_consent',
      'google_ad_personalization_consent', 'google_analytics_storage_consent',
      // Consent Mode transport settings rather than per-purpose decisions: they
      // control whether Google tags strip ad identifiers and whether gclid is
      // carried in the URL when ad_storage is denied. Kept in this group because
      // their value only makes sense next to the consent flags that drive them.
      'google_ads_data_redaction', 'google_url_passthrough',
      'microsoft_ad_storage_consent',
      'cp.OptanonConsent', 'cp.OptanonAlertBoxClosed', 'cp.eupubconsent-v2', 'cp.cc_cookie',
      // Sent as top-level beacon parameters alongside the payload, not inside it.
      'gdpr', 'gdpr_consent'
    ], labels: {
      'gdpr':         'IAB TCF applies (1 = in scope)',
      'gdpr_consent': 'IAB TCF consent string sent to the server',
      'google_ad_storage_consent':           'Consent Mode · ad_storage',
      'google_ad_user_data_consent':          'Consent Mode · ad_user_data',
      'google_ad_personalization_consent':    'Consent Mode · ad_personalization',
      'google_analytics_storage_consent':     'Consent Mode · analytics_storage',
      'google_ads_data_redaction':            'Consent Mode · redact ad ids when denied',
      'google_url_passthrough':               'Consent Mode · pass gclid when denied',
      'microsoft_ad_storage_consent':         'Microsoft UET · ad_storage',
      'tci.consent_type':                     'Tealium consent integration · decision type',
      'tci.event_id':                         'Tealium consent integration · event id',
      'tci.purposes_with_consent_all':        'Purposes consented · all',
      'tci.purposes_with_consent_processed':  'Purposes consented · processed',
      'tci.purposes_with_consent_unprocessed':'Purposes consented · unprocessed',
      'tci.from_queue':                       'Replayed from the consent queue',
      'tci.from_early_queue':                 'Replayed from the early queue (pre-CMP)',
      'tci.early_queue_reason':               'Why it was held (e.g. tealium-and-cmp-loading)',
      'tci.is_ready':                         'utag ready when the event was held',
      'tci.is_loading':                       'utag still loading when held',
      'cp.OptanonConsent':                    'OneTrust consent cookie',
      'cp.OptanonAlertBoxClosed':             'OneTrust banner dismissed at',
      'cp.eupubconsent-v2':                   'IAB TCF v2 consent string',
      'cp.cc_cookie':                         'Cookie-consent state'
    }},
    { name: 'Experiments', keys: [
      // Page.html.twig sets ab_group to an ARRAY of {ab_active, ab_specification},
      // one per GrowthBook experiment viewed. Flattened it arrives as the two
      // dotted keys; unflattened (or empty) it arrives as the bare 'ab_group'.
      'ab_group',
      'ab_group.ab_active', 'ab_group.ab_specification',
      // experiment_tw9599_variant and friends: the test id is baked into the
      // attribute name, so it can only be matched by prefix.
      'experiment_*'
    ], labels: {
      'ab_group':     'GrowthBook experiments viewed (array)',
      'experiment_*': 'Per-experiment variant (id is in the key)'
    }},
    // Labels below are Tealium's own definitions of its automatically-collected
    // data sources. The ut.* half is worth reading once: almost all of it is a
    // COPY of a tealium_* attribute, so a mismatch between the two on the same
    // hit means something rewrote one of them.
    { name: 'Tealium', keys: [
      'tealium_visitor_id', 'tealium_session_id', 'tealium_session_number',
      'tealium_session_event_number', 'tealium_random', 'tealium_timestamp_utc',
      'tealium_timestamp_epoch', 'tealium_timestamp_local',
      'tealium_account', 'tealium_profile', 'tealium_environment', 'tealium_datasource',
      'tealium_library_name', 'tealium_library_version',
      'ut.env', 'ut.profile', 'ut.version',
      'ut.account', 'ut.domain', 'ut.visitor_id', 'ut.session_id',
      'tealium.collect.datasourcekey', 'tealium.collect.profile',
      'tealium.collect.endpoint', 'tealium.collect.dataEnrichment', 'post_time'
    ], labels: {
      'tealium.collect.dataEnrichment': 'Collect tag enrichment mode (set by extension)',
      'tealium_visitor_id':           'Copy of the utag_main_v_id cookie',
      'tealium_session_id':           'Copy of utag_main_ses_id (start, epoch ms)',
      'tealium_session_number':       'Sessions for this visitor (utag_main__sn)',
      'tealium_session_event_number': 'Events so far this session (utag_main__se)',
      'tealium_random':               'Random number, stamped per hit',
      'tealium_timestamp_utc':        'UTC timestamp',
      'tealium_timestamp_epoch':      'Unix timestamp in seconds',
      'tealium_timestamp_local':      'Local timestamp',
      'tealium_account':              'Tealium account name',
      'tealium_profile':              'Tealium account profile',
      'tealium_environment':          'Publish environment (prod / qa / dev)',
      'tealium_datasource':           'Data source key',
      'tealium_library_name':         'Library name',
      'tealium_library_version':      'Library version',
      'ut.env':                       'Copy of tealium_environment',
      'ut.profile':                   'Copy of tealium_profile',
      'ut.version':                   'Publish version — utag.js version + timestamp',
      'ut.account':                   'Copy of tealium_account',
      'ut.domain':                    'Top-level domain used for setting cookies',
      'ut.visitor_id':                'Copy of tealium_visitor_id',
      'ut.session_id':                'Copy of tealium_session_id'
    }},
    // utag's own per-tag bookkeeping, which rides along inside the collect POST.
    // Keyed by tag UID: loader.cfg.<uid>.<field>. Reading send=0 or consent=0 for
    // a UID tells you why a tag stayed quiet, which nothing else exposes.
    // The numeric values are reported verbatim — utag's 'load' codes in particular
    // are not documented anywhere I would trust, so no meaning is invented here.
    { name: 'Tealium loader (per tag)', keys: [
      'loader.cfg.*', 'loader.*'
    ], labels: {
      'loader.cfg.*': 'Per-tag load/send/wait/consent, by tag UID',
      'loader.*':     'Any other utag loader bookkeeping'
    }},
    // The AudienceStream visitor profile, as treehouse-cdp returns it to the page
    // (Data Layer Enrichment / visitor lookup) and utag then sends back on the
    // next hits as va.<family>.<attribute id>. Over seventy keys on every hit, so
    // the group is catalogued but NOT ticked: it is in neither DEFAULT_ON nor a
    // migration, and stays one click away in Fields. Cataloguing it is what keeps
    // the VALUES: uncatalogued keys on a payload this size are kept as names only.
    // The ids mean nothing on their own, so each is labelled with its attribute
    // name in treehouse-cdp (read from the profile on 2026-11-20). An id added
    // there later is still captured under its family wildcard, just unlabelled.
    // 'audience_<key>_count_ts' is Tealium's own per-audience timestamp; it is
    // labelled with the audience name and no meaning is guessed beyond that.
    { name: 'AudienceStream visitor (va.*)', keys: [
      'va.properties.*', 'va.metrics.*', 'va.flags.*', 'va.dates.*', 'va.badges.*',
      'va.property_sets.*', 'va.metric_sets.*', 'va.property_lists.*',
      'va.secondary_ids.*', 'va.audiences.*', 'va.current_visit.*', 'va.*'
    ], labels: {
      'va.properties.*':     'Visitor property, by attribute id',
      'va.metrics.*':        'Visitor number, by attribute id',
      'va.flags.*':          'Visitor true/false, by attribute id',
      'va.dates.*':          'Visitor date (epoch ms), by attribute id',
      'va.badges.*':         'Visitor badge, by attribute id',
      'va.property_sets.*':  'Visitor set of strings, by attribute id',
      'va.metric_sets.*':    'Visitor tally, by attribute id',
      'va.property_lists.*': 'Visitor list of strings, by attribute id',
      'va.secondary_ids.*':  'Visitor stitching id, by attribute id',
      'va.audiences.*':      'Audiences the visitor is in',
      'va.current_visit.*':  'This visit\'s attributes, by attribute id',
      'va.*':                'Other AudienceStream visitor data',
      // A visitor keeps the timestamp of an audience after it is deleted from
      // the profile, so a key with no label below is an audience that is gone.
      'va.dates.audience_*': 'Audience · no longer in treehouse-cdp',
      'va.properties.account': 'Tealium account holding the visitor profile',
      'va.properties.profile': 'Tealium profile holding the visitor profile',
      'va.metrics.15': 'Total direct visits',
      'va.metrics.16': 'Total referred visits',
      'va.metrics.21': 'Lifetime visit count',
      'va.metrics.22': 'Lifetime event count',
      'va.metrics.25': 'Total time spent on site in minutes',
      'va.metrics.26': 'Average visit duration in minutes',
      'va.metrics.28': 'Weeks since first visit',
      'va.metrics.29': 'Average visits per week',
      'va.metrics.6334': 'HW - Trial Reactions Count',
      'va.metrics.6336': 'HW - Trial Day',
      'va.metrics.6340': 'HW - Trial Reactions (daily)',
      'va.metrics.6435': 'Paid Conversion - Event Time',
      'va.metrics.6436': 'Paid Conversion - Event Time Ms',
      'va.metrics.6450': 'Paid Conversion - Revenue',
      'va.metrics.6451': 'Paid Conversion - Revenue Ex VAT',
      'va.metrics.6557': 'HW - Reg Day',
      'va.dates.23': 'First visit',
      'va.dates.24': 'Last visit',
      'va.dates.6281': 'HW - Last Reaction Sent (ts)',
      'va.dates.6285': 'HW - Last Reaction Paywall (ts)',
      'va.dates.6328': 'HW - Trial Started (ts)',
      'va.dates.6352': 'Univé area last seen',
      'va.properties.17': 'Last event URL',
      'va.properties.54': 'Lifetime devices used (favorite)',
      'va.properties.56': 'Lifetime browser types used (favorite)',
      'va.properties.58': 'Lifetime operating systems used (favorite)',
      'va.properties.60': 'Lifetime platforms used (favorite)',
      'va.properties.62': 'Lifetime browser versions used (favorite)',
      'va.properties.5078': 'Latest Visited Brand',
      'va.properties.5080': 'Latest Tealium Event',
      'va.properties.5084': 'Latest Customer ID Hashed',
      'va.properties.5086': 'Latest Subscription Status',
      'va.properties.5092': 'Latest Customer ID',
      'va.properties.5096': 'Latest Customer Email',
      'va.properties.5100': 'Latest Customer First Name',
      'va.properties.5103': 'Latest Customer Last Name',
      'va.properties.6275': 'HW - Account ID',
      'va.properties.6283': 'Tealium Visitor ID',
      'va.properties.6330': 'HW - Active Alerts Count',
      'va.properties.6338': 'HW - Trial Alerts (daily)',
      'va.properties.6342': 'HW - Payment Method',
      'va.properties.6388': 'HW - Latest IP',
      'va.properties.6390': 'PA - Latest IP',
      'va.properties.6391': 'RAR - Latest IP',
      'va.properties.6392': 'TPT - Latest IP',
      'va.properties.6394': 'HW - Latest User Agent',
      'va.properties.6395': 'PA - Latest User Agent',
      'va.properties.6396': 'RAR - Latest User Agent',
      'va.properties.6397': 'TPT - Latest User Agent',
      'va.properties.6399': 'HW - Latest Page URL',
      'va.properties.6400': 'RAR - Latest Page URL',
      'va.properties.6401': 'PA - Latest Page URL',
      'va.properties.6402': 'TPT - Latest Page URL',
      'va.properties.6404': 'HW - Latest FBP',
      'va.properties.6405': 'PA - Latest FBP',
      'va.properties.6406': 'RAR - Latest FBP',
      'va.properties.6407': 'TPT - Latest FBP',
      'va.properties.6409': 'HW - Latest FBC',
      'va.properties.6410': 'PA - Latest FBC',
      'va.properties.6411': 'RAR - Latest FBC',
      'va.properties.6412': 'TPT - Latest FBC',
      'va.properties.6419': 'HW - Latest TikTok Cookie',
      'va.properties.6423': 'HW - Latest Snap Cookie',
      'va.properties.6432': 'Paid Conversion - Status',
      'va.properties.6433': 'Paid Conversion - Brand',
      'va.properties.6434': 'Paid Conversion - Event ID',
      'va.properties.6437': 'Paid Conversion - Subscription ID',
      'va.properties.6438': 'Paid Conversion - Currency',
      'va.properties.6439': 'Paid Conversion - Email SHA256',
      'va.properties.6440': 'Paid Conversion - External ID',
      'va.properties.6441': 'Paid Conversion - First Name SHA256',
      'va.properties.6442': 'Paid Conversion - Last Name SHA256',
      'va.properties.6443': 'Paid Conversion - Country SHA256',
      'va.properties.6558': 'HW - Reg Alerts (daily)',
      'va.properties.6567': 'Paid Conversion - Google Date Time',
      'va.properties.6568': 'Paid Conversion - Retraction Date Time',
      'va.properties.6599': 'Paid Conversion - Trial Gclid',
      'va.properties.6600': 'Paid Conversion - Trial Wbraid',
      'va.properties.6601': 'Paid Conversion - Trial Gbraid',
      'va.properties.6602': 'Paid Conversion - Trial TikTok Click ID',
      'va.properties.6603': 'Paid Conversion - Trial Snap Click ID',
      'va.properties.6604': 'Paid Conversion - Trial Addrevenue Click ID',
      'va.properties.6605': 'Paid Conversion - Trial Addrevenue Channel ID',
      'va.properties.6608': 'HW - Gclid at Trial Start',
      'va.properties.6609': 'HW - Latest Consented Gclid',
      'va.properties.6628': 'Office - Customer ID',
      'va.properties.6629': 'Office - Listing Submission Event ID',
      'va.properties.6630': 'Office - Listing Submission Google Date Time',
      'va.properties.6631': 'Office - Verification Event ID',
      'va.properties.6632': 'Office - Verification Google Date Time',
      'va.flags.27': 'Returning visitor',
      'va.flags.5088': 'Is Registered User',
      'va.flags.5111': 'Is Registered User Only',
      'va.flags.6279': 'HW - Reacted To Listing',
      'va.flags.6332': 'HW - Trial D0 Warm',
      'va.flags.6344': 'HW - Cancelled In Trial',
      'va.flags.6414': 'HW - Advertising Consent',
      'va.flags.6415': 'PA - Advertising Consent',
      'va.flags.6416': 'RAR - Advertising Consent',
      'va.flags.6417': 'TPT - Advertising Consent',
      'va.flags.6444': 'HW - Paid Send',
      'va.flags.6445': 'PA - Paid Send',
      'va.flags.6446': 'RAR - Paid Send',
      'va.flags.6447': 'TPT - Paid Send',
      'va.flags.6566': 'HW - Visited huurwoningen.com',
      'va.flags.6569': 'HW - Reversed Send',
      'va.flags.6570': 'PA - Reversed Send',
      'va.flags.6571': 'RAR - Reversed Send',
      'va.flags.6572': 'TPT - Reversed Send',
      'va.flags.6573': 'HW - Paid Gads Send',
      'va.flags.6584': 'HW - Paid Addrevenue Send',
      'va.flags.6633': 'HW - Listing Submission Gads Send',
      'va.flags.6634': 'HW - Landlord Verified Gads Send',
      'va.badges.30': 'Fan',
      'va.badges.31': 'Frequent visitor',
      'va.badges.32': 'Unbadged',
      'va.badges.5076': 'Test Badge',
      'va.badges.5104': 'has a Customer ID',
      'va.badges.5106': 'has Consent Functional',
      'va.badges.5108': 'has Consent Performance',
      'va.badges.5109': 'has Consent Strictly Necessary',
      'va.badges.5110': 'has Consent Advertising',
      'va.property_sets.5070': 'Visited Brands',
      'va.property_sets.5070.*': 'Visited Brands (one entry)',
      'va.property_sets.5133': 'Trial Subscription by Brand',
      'va.property_sets.5133.*': 'Trial Subscription by Brand (one entry)',
      'va.property_sets.5135': 'Active Subscription by Brand',
      'va.property_sets.5135.*': 'Active Subscription by Brand (one entry)',
      'va.property_sets.5136': 'Non Renewing Subscription by Brand',
      'va.property_sets.5136.*': 'Non Renewing Subscription by Brand (one entry)',
      'va.property_sets.5137': 'Cancelled Subscription by Brand',
      'va.property_sets.5137.*': 'Cancelled Subscription by Brand (one entry)',
      'va.metric_sets.55': 'Lifetime devices used',
      'va.metric_sets.55.*': 'Lifetime devices used (one entry)',
      'va.metric_sets.57': 'Lifetime browser types used',
      'va.metric_sets.57.*': 'Lifetime browser types used (one entry)',
      'va.metric_sets.59': 'Lifetime operating systems used',
      'va.metric_sets.59.*': 'Lifetime operating systems used (one entry)',
      'va.metric_sets.61': 'Lifetime platforms used',
      'va.metric_sets.61.*': 'Lifetime platforms used (one entry)',
      'va.metric_sets.63': 'Lifetime browser versions used',
      'va.metric_sets.63.*': 'Lifetime browser versions used (one entry)',
      'va.property_lists.5090': 'Latest Consent Decision',
      'va.property_lists.5090.*': 'Latest Consent Decision (one entry)',
      'va.secondary_ids.5082': 'Customer ID VID',
      'va.secondary_ids.6638': 'Office Customer ID VID',
      'va.current_visit.metrics.7': 'This visit · Event count',
      'va.current_visit.metrics.12': 'This visit · Visit duration',
      'va.current_visit.dates.10': 'This visit · Visit start',
      'va.current_visit.dates.11': 'This visit · Visit end',
      'va.current_visit.properties.5': 'This visit · Entry URL',
      'va.current_visit.properties.6': 'This visit · Exit URL',
      'va.current_visit.properties.44': 'This visit · Active browser type',
      'va.current_visit.properties.45': 'This visit · Active operating system',
      'va.current_visit.properties.46': 'This visit · Active device',
      'va.current_visit.properties.47': 'This visit · Active platform',
      'va.current_visit.properties.48': 'This visit · Active browser version',
      'va.current_visit.properties.5074': 'This visit · Trace ID',
      'va.current_visit.flags.13': 'This visit · Referred visit',
      'va.current_visit.flags.14': 'This visit · Direct visit',
      'va.current_visit.flags.5147': 'This visit · is Bot Traffic',
      'va.dates.audience_treehouse_treehouse-cdp_1113_count_ts': 'Audience · ADS - Univé service area',
      'va.dates.audience_treehouse_treehouse-cdp_1127_count_ts': 'Audience · HW - Paid Addrevenue Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1122_count_ts': 'Audience · HW - Paid Gads Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1114_count_ts': 'Audience · HW - Paid Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1118_count_ts': 'Audience · HW - Reg D1 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1120_count_ts': 'Audience · HW - Reg D12 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1121_count_ts': 'Audience · HW - Reg D25 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1119_count_ts': 'Audience · HW - Reg D5 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1123_count_ts': 'Audience · HW - Reversed Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1103_count_ts': 'Audience · HW - Trial D1 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1104_count_ts': 'Audience · HW - Trial D1 Warm',
      'va.dates.audience_treehouse_treehouse-cdp_1111_count_ts': 'Audience · HW - Trial D11 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1112_count_ts': 'Audience · HW - Trial D11 Warm',
      'va.dates.audience_treehouse_treehouse-cdp_1105_count_ts': 'Audience · HW - Trial D2 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1107_count_ts': 'Audience · HW - Trial D2 Holdout',
      'va.dates.audience_treehouse_treehouse-cdp_1106_count_ts': 'Audience · HW - Trial D2 Warm',
      'va.dates.audience_treehouse_treehouse-cdp_1108_count_ts': 'Audience · HW - Trial D7 Cold',
      'va.dates.audience_treehouse_treehouse-cdp_1110_count_ts': 'Audience · HW - Trial D7 Hot',
      'va.dates.audience_treehouse_treehouse-cdp_1109_count_ts': 'Audience · HW - Trial D7 Warm',
      'va.dates.audience_treehouse_treehouse-cdp_1115_count_ts': 'Audience · PA - Paid Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1124_count_ts': 'Audience · PA - Reversed Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_xG8i8EzJZBX7FTtREjeXu_count_ts': 'Audience · Paying subscribers - HW',
      'va.dates.audience_treehouse_treehouse-cdp_L3tABJPofDA0t4muMdK19_count_ts': 'Audience · Paying subscribers - PA',
      'va.dates.audience_treehouse_treehouse-cdp_S6bzCj3Ef0kA-hWgXODj7_count_ts': 'Audience · Paying subscribers - RAR',
      'va.dates.audience_treehouse_treehouse-cdp_xjW3137Y7rlG2z0m3xVLO_count_ts': 'Audience · Paying subscribers - TPT',
      'va.dates.audience_treehouse_treehouse-cdp_1116_count_ts': 'Audience · RAR - Paid Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1125_count_ts': 'Audience · RAR - Reversed Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1102_count_ts': 'Audience · Reaction Paywall Abandoned - HW',
      'va.dates.audience_treehouse_treehouse-cdp_5AWBirb5YquUivyMrfh4y_count_ts': 'Audience · Registered Users Only - HW',
      'va.dates.audience_treehouse_treehouse-cdp_AR4uvECFYGZx84uwQB-ei_count_ts': 'Audience · Registered Users Only - PA',
      'va.dates.audience_treehouse_treehouse-cdp_LsHnSbSe4SrUVxmYjfWQU_count_ts': 'Audience · Registered Users Only - RAR',
      'va.dates.audience_treehouse_treehouse-cdp_rsy3oDWYsnZl5g06C-Uq5_count_ts': 'Audience · Registered Users Only - TPT',
      'va.dates.audience_treehouse_treehouse-cdp_1117_count_ts': 'Audience · TPT - Paid Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_1126_count_ts': 'Audience · TPT - Reversed Send Audience',
      'va.dates.audience_treehouse_treehouse-cdp_W2rDLDLQxFZPtRk_c5jkV_count_ts': 'Audience · Trial subscribers - HW',
      'va.dates.audience_treehouse_treehouse-cdp_uteCc6JbW6Y_H7DwKIN5j_count_ts': 'Audience · Trial subscribers - PA',
      'va.dates.audience_treehouse_treehouse-cdp_kxhLnY0QTnm-Z1hquZumr_count_ts': 'Audience · Trial subscribers - RAR',
      'va.dates.audience_treehouse_treehouse-cdp_z-EMt_yqC7Ch2HTnlVSvp_count_ts': 'Audience · Trial subscribers - TPT'
    }},
    { name: 'Tealium cookies', keys: [
      'cp.utag_main_v_id', 'cp.utag_main_ses_id', 'cp.utag_main__sn', 'cp.utag_main__ss',
      'cp.utag_main__se', 'cp.utag_main__st', 'cp.utag_main__pn',
      'cp.utag_main_dc_visit', 'cp.utag_main_dc_event', 'cp.utag_main_dc_region',
      'cp.utag_main_dc_group', 'cp.utagdb'
    ], labels: {
      'cp.utag_main_v_id':   'Visitor id',
      'cp.utag_main_ses_id': 'Session id (session start, epoch ms)',
      'cp.utag_main__sn':    'Session number',
      'cp.utag_main__ss':    'First hit of the session (1 = yes)',
      'cp.utag_main__se':    'Events so far this session',
      'cp.utag_main__st':    'Session expires at (epoch ms)',
      'cp.utag_main__pn':    'Page views this session',
      'cp.utagdb':           'utag debug mode',
      // Previously left unlabelled as guesswork. Tealium documents all four: they
      // are set by the Collect tag, not by utag.js itself, which is why they only
      // appear once that tag is live.
      'cp.utag_main_dc_visit':  'Sessions in which the Collect tag has fired',
      'cp.utag_main_dc_event':  'Events for which the Collect tag has fired',
      'cp.utag_main_dc_region': 'AudienceStream region storing this visit',
      'cp.utag_main_dc_group':  'Random number for the Collect sample size'
    }},
    // The site's OWN cookies — neither utag's nor a vendor's, so they belong in
    // neither group above. Mapped as Cookie data sources in the profile, which is
    // the only reason they reach a beacon at all, and worth seeing for exactly
    // that reason: a first-party cookie leaving the browser is a decision
    // somebody made in Tealium, not something the site does by itself.
    { name: 'Site cookies', keys: [
      'cp.trace_id', 'cp.latest_search_locations',
      // Session cookie set by the inline utag_data script only when the browser
      // reports navigator.webdriver; the server then sends actor.* = automation.
      'cp.th_actor'
    ], labels: {
      'cp.latest_search_locations': 'Recent search locations, as stored by the site',
      'cp.th_actor':                'Automated browser seen this visit (webdriver)'
    }},
    { name: 'Browser / viewport', keys: [
      'browser.height', 'browser.width', 'browser.screen_height', 'browser.screen_width',
      'browser.timezone_offset', 'browser.*'
    ], labels: {
      'browser.height':          'Viewport height',
      'browser.width':           'Viewport width',
      'browser.screen_height':   'Screen height',
      'browser.screen_width':    'Screen width',
      'browser.timezone_offset': 'Timezone offset from UTC (minutes)',
      'browser.*':               'Any other browser attribute'
    }},
    // utag's navigation-timing block: 14 keys of pure plumbing, so it gets one
    // wildcard rather than fourteen checkboxes. Off by default — tick it when you
    // are actually chasing a performance question.
    { name: 'Performance timing', keys: [
      'timing.*'
    ], labels: {
      'timing.*': 'Navigation timing (dns, ttfb, load …) + context'
    }},
    { name: 'Page / DOM', keys: [
      'dom.url', 'dom.pathname', 'dom.referrer', 'dom.title', 'dom.query_string',
      'dom.domain', 'dom.hash', 'dom.viewport_width', 'dom.viewport_height',
      'browser_agent', 'language_settings_browser'
    ], labels: {
      'dom.url':             'Full URL of the page (document.URL)',
      'dom.pathname':        'URL path, without query string or domain',
      'dom.referrer':        'URL of the previous page (document.referrer)',
      'dom.title':           'Text between the <title> tags',
      'dom.query_string':    'Full query string (location.search)',
      'dom.domain':          'Full domain of the URL (location.hostname)',
      'dom.hash':            'URL hash fragment, without the #',
      'dom.viewport_width':  'Width of the browser viewport',
      'dom.viewport_height': 'Height of the browser viewport'
    }},
    { name: 'Meta tags', keys: [
      'meta.og:title', 'meta.og:url', 'meta.og:image', 'meta.description',
      'meta.og:description', 'meta.og:site_name', 'meta.og:type',
      'meta.og:image:width', 'meta.og:image:height', 'meta.og:image:type',
      'meta.twitter:card', 'meta.viewport', 'meta.robots',
      'meta.facebook-domain-verification',
      // Two senses of "meta" collide in this group and it is worth being explicit
      // about which is which. Everything above is an HTML <meta> tag the site
      // publishes about itself. These two are CUSTOM data sources added to feed
      // the Meta (Facebook) tags — same 'meta.' prefix, different Meta. They are
      // catalogued here because that prefix is what the payload carries; the
      // labels say who they are for.
      'meta.pageview_name', 'meta.external_ids'
    ], labels: {
      'meta.facebook-domain-verification': 'Meta domain-verification token',
      'meta.pageview_name': 'Custom UDO — page-view name sent to Meta',
      // Meta's advanced-matching external_id, plural because the site can supply
      // more than one id for the same person. Deliberately not described as
      // "hashed": whether these arrive already hashed is a property of this
      // profile's mapping, not of the attribute, so check the fb/tr row's ud[*
      // parameters to see what actually left the browser.
      'meta.external_ids':  'Custom UDO — external_id(s) for Meta matching'
    }},
    // Everything above this group is the site telling you about itself. These are
    // the identifiers an AD STACK has left in the browser, and a live pararius
    // capture surfaced them as uncatalogued — worth naming, because a cross-site
    // advertising id sitting in localStorage on a rental site is a finding, not
    // plumbing. One wildcard for the SharedID family: the base key and its three
    // timestamp siblings are one id, not four checkboxes.
    { name: 'localStorage', keys: [
      'ls.tealium_timing', 'ls.lastExternalReferrer', 'ls.lastExternalReferrerTime',
      'ls.dfValue', 'ls._gcl_ls', 'ls._uetsid', 'ls._uetsid_exp',
      'ls._uetvid', 'ls._uetvid_exp', 'ls.__paypal_gw_*',
      'ls.rlv_userid_sharedId*', 'ls.panoramaId', 'ls.panoramaId_expiry',
      // Same Criteo/RTB House pair as the cp. cookies below, also written to
      // localStorage — worth keeping as its own line rather than assuming the
      // cookie is the only copy. '_grecaptcha' is Google reCAPTCHA's own client
      // token, unrelated to any ad vendor. 'webchat-local-data' is a chat
      // widget's persisted state; which widget is not identifiable from the key
      // alone, so the label says only what the key implies.
      'ls.cto_bundle', 'ls.__rtbh.uid', 'ls.__rtbh.lid', 'ls._grecaptcha',
      'ls.webchat-local-data', 'ls.u_sclid', 'ls.u_sclid_r', 'ls.tooltip-shown',
      'ls.dignify-webchat-widget:trail:*',
      // The site's own stores (front-end, src/Shared/Website/Helper). th_serp_clicks
      // is the SERP-to-ODP handoff behind odp.serp_*: listing id -> request id,
      // position, page and time of the click, at most 20, read for 30 minutes.
      // seenListings is listing id -> when it was seen, at most 500.
      'ls.th_serp_clicks', 'ls.seenListings',
      // Tealium's own copy of the AudienceStream visitor profile — the same data
      // the va.* group carries flattened — plus when it was last refreshed. The
      // per-profile key is tealium_va_<account>_<profile>; the account is always
      // treehouse here, which keeps the wildcard off tealium_va_update.
      'ls.tealium_va', 'ls.tealium_va_update', 'ls.tealium_va_treehouse_*'
    ], labels: {
      'ls.th_serp_clicks':       'SERP clicks → odp.serp_* (site, 30-min handoff)',
      'ls.seenListings':         'Listings this browser has seen (site, max 500)',
      'ls.tealium_va':           'Tealium cache of the visitor profile (= va.*)',
      'ls.tealium_va_update':    'When that visitor-profile cache was refreshed',
      'ls.tealium_va_treehouse_*': 'Visitor-profile cache, per Tealium profile',
      // 'sharedId' is Prebid's SharedID user-id module; the rlv_ prefix is the
      // wrapper that stores it. Named for what it IS rather than for whichever
      // vendor put it there, which is the part I cannot confirm from a capture.
      'ls.rlv_userid_sharedId*': 'Prebid SharedID advertising id (+ its stamps)',
      'ls.panoramaId':           'Lotame Panorama ID — cross-site advertising id',
      // Catalogued as the pair even though only the expiry has been seen: they
      // are written together, so the other one arriving later should not read as
      // something new and unknown.
      'ls.panoramaId_expiry':    'When the Panorama ID expires',
      // Criteo categorises this one itself, in its own OneTag documentation, as
      // a marketing cookie that "provides functions across pages" with a
      // 13-month lifetime — i.e. the id that lets Criteo recognise the same
      // visitor on a later page or a later visit.
      'ls.cto_bundle':           'Criteo cross-visit match id (~13-month life)',
      // RTB House's own cookie-matching docs use "UID" for the id its endpoint
      // exchanges with a publisher, which is this cookie. Third-party scanners
      // (Cookiepedia) confirm __rtbh.lid is RTB House too, in the same
      // targeting/advertising category, but neither RTB House nor those
      // scanners document what distinguishes "lid" from "uid" — so the second
      // label says only what is shared, not a guessed distinction.
      'ls.__rtbh.uid':           'RTB House retargeting — their user id (UID)',
      'ls.__rtbh.lid':           'RTB House — pairs with __rtbh.uid; lid unknown',
      // Google's own reCAPTCHA FAQ describes this as existing "for the purpose
      // of providing its risk analysis" — i.e. anti-fraud/anti-bot scoring, not
      // advertising.
      'ls._grecaptcha':          'Google reCAPTCHA anti-bot token, not ad-related',
      'ls.webchat-local-data':   'Chat widget — persisted state, vendor unknown',
      // Snap's click-id pair, named after the u_sclid parameter; the _r copy is
      // undocumented, same as cp._scid_r above, so its label says no more.
      'ls.u_sclid':              'Snap click id (sclid)',
      'ls.u_sclid_r':            'Snap — companion of u_sclid, purpose undocumented',
      'ls.tooltip-shown':        'Flag that a tooltip was shown; source unknown',
      // The key is dignify-webchat-widget:trail:<widget id>; the id is the part
      // that varies, hence the wildcard.
      'ls.dignify-webchat-widget:trail:*': 'Dignify chat widget — trail, per widget (id in key)'
    }},
    { name: 'sessionStorage', keys: [
      'ss.tealium_fired_events', 'ss.dfValue', 'ss.checkout-conversion:*',
      'ss.adroll_dqs', 'ss.adroll_flgs', 'ss.__rtbh.uid', 'ss.__rtbh.lid',
      'ss.webchat-session-data',
      // maze-us and maze:widgets. Named for Maze, the user-research tool whose
      // snippet shows in-page surveys; inferred from the key names, not from a
      // vendor document, so the label claims no more than that.
      'ss.maze*'
    ], labels: {
      'ss.maze*':                 'Maze user-research widget — session state',
      // Both names turn up only in other sites' cookie-policy disclosures and
      // cookie-scanner directories (cookie.is, Cookiepedia) as "AdRoll,
      // uncategorised, no description available" — AdRoll's own published
      // cookie list (help.adroll.com) names _adroll/_adroll_shared/_adroll_fpc/
      // __ar_v4 and does not mention either of these two. So: confirmed as
      // AdRoll's, not confirmed as to what they do — same treatment as
      // cp.__eoi above rather than a guessed purpose.
      'ss.adroll_dqs':            'AdRoll — undocumented session flag',
      'ss.adroll_flgs':           'AdRoll — undocumented session flags',
      'ss.__rtbh.uid':            'RTB House retargeting — user id (session copy)',
      'ss.__rtbh.lid':            'RTB House — pairs with __rtbh.uid, session copy',
      'ss.webchat-session-data':  'Chat widget — session state, vendor unknown'
    }},
    { name: 'Other vendors', keys: [
      'cp._ga', 'cp._ga_*', 'cp._fbp', 'cp._uetsid', 'cp._uetvid', 'cp._gcl_au',
      // Google's cookies are named _gcl_au / _gcl_aw / _gcl_gs, so the
      // single-underscore cp. spellings are the correct mappings. The
      // double-underscore spellings ALSO turn up in payloads — three of them now,
      // one per family member — and are listed so they are captured rather than
      // dropped. They point at mistyped Cookie data sources in the profile and are
      // worth fixing there; until they are, the pair tells you which of the two
      // your tags actually read.
      'cp.__gcl_au', 'cp.__gcl_aw', 'cp.__gcl_gs',
      'cp._gcl_aw', 'cp._gcl_dc', 'cp._gcl_gs', 'cp._fbc', 'cp._clck', 'cp._clsk',
      'cp._awin_awc', 'cp.awc',
      'cp.g_state', 'cp._ta', 'cp._tas', 'cp._tac', 'cp.__eoi',
      'clarity.project_id', 'meta.facebook.pixel_id',
      'fb_event_id_*',
      // Same idea as fb_event_id_*, written by the LinkedIn Insight tag template:
      // linkedin_event_id_<conversionId>_<tag UID>. A page view has no
      // conversionId, hence the double underscore in linkedin_event_id__84.
      'linkedin_event_id_*',
      // The TikTok and Snap tag templates do the same (huurwoningen-nl only so
      // far). TikTok writes two per event, tiktok_event_id_<Event> and
      // tiktok_event_id_<Event>_<tag UID>; Snap writes snap_event_id_<EVENT>_<tag
      // UID> and sends that same value as the pixel's client_dedup_id.
      'tiktok_event_id_*', 'snap_event_id_*',
      // Snapchat and TikTok pixel cookies, mapped as Cookie data sources.
      'cp._scid', 'cp._scid_r',
      'cp._ttp', 'cp._tt_enable_cookie', 'cp.ttcsid', 'cp.ttcsid_*',
      // Same Criteo/RTB House ids as the ls./ss. entries above, this time as
      // the cookie itself rather than its localStorage/sessionStorage copy.
      'cp.cto_bundle', 'cp.__rtbh.uid', 'cp.__rtbh.lid',
      // QUERY PARAMETER data sources (qp.*), not cookies. _gl is Google's, which
      // is why it sits in this group; _target_path is not a vendor's.
      'qp._gl', 'qp._target_path'
    ], labels: {
      'fb_event_id_*': 'Meta event id for pixel/CAPI dedupe (per tag)',
      'linkedin_event_id_*': 'LinkedIn event id for dedupe (conversion + tag)',
      'tiktok_event_id_*':   'TikTok event id for pixel/API dedupe (per event)',
      'snap_event_id_*':     'Snap event id = client_dedup_id (event + tag)',
      'cp._scid':            'Snap browser id (sent as u_c1)',
      // Snap documents _scid_r only as a pixel cookie alongside _scid; what the
      // _r copy adds is not documented, so the label says no more than that.
      'cp._scid_r':          'Snap — companion of _scid, purpose undocumented',
      'cp._ttp':             'TikTok browser id',
      'cp._tt_enable_cookie':'TikTok — cookies-writable check',
      'cp.ttcsid':           'TikTok session id',
      'cp.ttcsid_*':         'TikTok session id, per pixel (id is in the key)',
      // See the ls.cto_bundle / ls.__rtbh.* labels above for what is and is not
      // documented about these two vendors.
      'cp.cto_bundle':  'Criteo cross-visit match id (~13-month life)',
      'cp.__rtbh.uid':  'RTB House retargeting — their user id (UID)',
      'cp.__rtbh.lid':  'RTB House — pairs with __rtbh.uid; lid unknown',
      'cp._ga':      'GA client id',
      'cp._ga_*':    'GA4 session state (per property)',
      'cp._fbp':     'Meta browser id',
      'cp._fbc':     'Meta click id (from fbclid on landing page)',
      'cp._clck':    'Clarity visitor id',
      'cp._clsk':    'Clarity session id',
      'cp._awin_awc': 'Awin click ref (awc), set by the MasterTag',
      'cp.awc':      'Awin click ref set on the landing page',
      'cp._uetsid':  'Microsoft UET session id',
      'cp._uetvid':  'Microsoft UET visitor id',
      'cp._gcl_au':  'Google Ads first-party click id',
      'cp._gcl_aw':  'Google Ads click id from Search (gclid)',
      'cp._gcl_dc':  'Google Ads click id from Display (dclid)',
      // Correction: I previously labelled this "mistyped, always empty". A live
      // capture proved otherwise — it carries a normal Google Ads value. There is
      // a real cookie by this name here; Google's own is the single-underscore
      // _gcl_au, so both exist and it is worth knowing which your tags read.
      'cp.__gcl_au': 'Google Ads click id — non-standard __ cookie',
      // Google's Conversion Linker help says it "sets ad click information in
      // cookies named _gcl_*, such as _gcl_aw and _gcl_gs" — that sentence is the
      // whole of the primary source on _gcl_gs. What it contains beyond ad click
      // information is not documented anywhere I would cite, so the label says
      // only what Google says. In captures here it arrives alongside _gcl_aw on
      // Google-sourced landings.
      'cp._gcl_gs':   'Google Ads click info — Conversion Linker',
      // Same story as __gcl_au: the __ spelling is not Google's, so a value in one
      // of these came from a data source in the profile, not from the Google tag.
      'cp.__gcl_aw':  'Google Ads Search click id, __ misspelling',
      'cp.__gcl_gs':  'Google Ads click info — non-standard __ cookie',
      'cp.g_state':  'Google One Tap state',
      // Google sets this one and does not document it. What can be said without
      // guessing: it appears on EEA traffic alongside consent-mode hits and is
      // read by Google's ad tags, so it belongs with the rest of them here.
      'cp.__eoi':    'Google ad cookie — EEA traffic, undocumented',
      'qp._gl':      'Google cross-domain linker — ids across domains',
      'qp._target_path': 'Query parameter _target_path on the landing URL'
    }},
    // Values the PROFILE writes into the payload, not the site: Tealium "Set Data
    // Values" and JavaScript extensions that hold each vendor's account id and
    // switches, so the tag templates read them from the data layer instead of
    // hard-coding them. Read off the live prod utag.js of every web profile.
    // Seeing one on a beacon means the extension ran for that hit; a pixel id
    // that differs from the vendor row's own id is a mapping bug worth chasing.
    //
    // The <vendor>.* wildcards catch the per-event siblings (eventName, value,
    // conversionLabel …) that the conversion extensions set only on the hits
    // that need them.
    { name: 'Tag config (Tealium extensions)', keys: [
      'meta_pixel.pixelId', 'meta_pixel.autoConfig', 'meta_pixel.autoPageView',
      'meta_pixel.disablePushState', 'meta_pixel.trackSingle',
      'meta_pixel.eventName', 'meta_pixel.value', 'meta_pixel.contentType', 'meta_pixel.*',
      'google_ads.conversionId', 'google_ads.conversionLabel', 'google_ads.value',
      'google_ads.crossDomains', 'google_ads.*',
      'ga4.measurementId',
      'snap_pixel.pixelId', 'snap_pixel.eventName', 'snap_pixel.value', 'snap_pixel.*',
      'tiktok_pixel.pixelId', 'tiktok_pixel.eventName', 'tiktok_pixel.value', 'tiktok_pixel.*',
      'linkedin_insight.partnerId', 'linkedin_insight.conversionId', 'linkedin_insight.*',
      'bing_uet.tagId', 'awin.advertiserId', 'promptwatch.projectId',
      'openai.pixel_id', 'openai.event_name', 'openai.value', 'openai.currency',
      'trovit.account_id', 'trovit.country',
      'rtbhouse.taggingHash', 'rtbhouse.*',
      // Derived per hit rather than constant, but it exists only to feed the
      // conversion tags. The other two derived values (serp_result.location,
      // ad_target.univeArea) sit with the page data they are read from.
      'subscription.orderId'
    ], labels: {
      'meta_pixel.pixelId':          'Meta pixel id this profile fires',
      'meta_pixel.autoConfig':       'Meta automatic configuration on/off',
      'meta_pixel.autoPageView':     'Meta tag sends its own PageView',
      'meta_pixel.disablePushState': 'Meta: no PageView on history.pushState',
      'meta_pixel.trackSingle':      'Meta: send to this pixel only (trackSingle)',
      'meta_pixel.eventName':        'Meta event this hit maps to (lowercase)',
      'meta_pixel.value':            'Meta event value',
      'meta_pixel.contentType':      'Meta content_type (home_listing on ODP events)',
      'meta_pixel.*':                'Any other Meta tag setting',
      'google_ads.conversionId':     'Google Ads account id (AW-…)',
      'google_ads.conversionLabel':  'Google Ads conversion label for this hit',
      'google_ads.value':            'Google Ads conversion value',
      'google_ads.crossDomains':     'Conversion Linker cross-domain list',
      'google_ads.*':                'Any other Google Ads tag setting',
      'ga4.measurementId':           'GA4 measurement id (G-…)',
      'snap_pixel.pixelId':          'Snapchat pixel id',
      'snap_pixel.eventName':        'Snapchat event this hit maps to',
      'snap_pixel.value':            'Snapchat event value',
      'snap_pixel.*':                'Any other Snapchat tag setting',
      'tiktok_pixel.pixelId':        'TikTok pixel id',
      'tiktok_pixel.eventName':      'TikTok event this hit maps to',
      'tiktok_pixel.value':          'TikTok event value',
      'tiktok_pixel.*':              'Any other TikTok tag setting',
      'linkedin_insight.partnerId':  'LinkedIn Insight partner id',
      'linkedin_insight.conversionId': 'LinkedIn conversion id for this hit',
      'linkedin_insight.*':          'Any other LinkedIn tag setting',
      'bing_uet.tagId':              'Microsoft UET tag id',
      'awin.advertiserId':           'Awin advertiser id',
      'promptwatch.projectId':       'PromptWatch project id',
      'openai.pixel_id':             'OpenAI pixel id',
      'openai.event_name':           'OpenAI event this hit maps to',
      'openai.value':                'OpenAI event value',
      'openai.currency':             'OpenAI event currency',
      'trovit.account_id':           'Thribee / Trovit account id',
      'trovit.country':              'Thribee / Trovit country',
      'rtbhouse.taggingHash':        'RTB House tagging hash',
      'rtbhouse.*':                  'RTB House conversion class / value',
      // Platform.affiliate_data.subscription_id, overridden by ?subscription_id=
      // or ?subscribed= on the landing URL.
      'subscription.orderId':        'Subscription id, used as conversion order id'
    }},
    // Campaign tagging, as Tealium's built-in Query String data sources read it
    // off the landing URL: every ?utm_x= arrives as qp.utm_x. Only present on
    // the hits of a page whose URL carries them, so an empty group on an
    // internal navigation is expected. The first five are the classic set; the
    // last four are GA4's later additions and rarely filled in.
    { name: 'Campaign (UTM)', keys: [
      'qp.utm_source', 'qp.utm_medium', 'qp.utm_campaign', 'qp.utm_term',
      'qp.utm_content', 'qp.utm_id', 'qp.utm_source_platform',
      'qp.utm_creative_format', 'qp.utm_marketing_tactic',
      // Not from the site: the Collect tag's own extension ("Collect - Strip
      // click ids without Targeting consent") removes the click ids from a
      // visitor without C0004 and keeps only which network the click came from.
      // So it shows on i.gif beacons, never in utag_data, and only without C0004.
      'paid_click_source',
      // Pararius Office copies these from the URL into utag_data as top-level
      // keys (no qp. prefix), only when the value matches ^[A-Za-z0-9._~|:-]{1,100}$.
      'utm_source', 'utm_medium', 'utm_campaign', 'gclid', 'gbraid', 'wbraid',
      'fbclid', 'msclkid', 'ttclid', 'li_fat_id', 'rdt_cid'
    ], labels: {
      'qp.utm_source':          'Traffic source (google, newsletter …)',
      'qp.utm_medium':          'Medium (cpc, email, social …)',
      'qp.utm_campaign':        'Campaign name',
      'qp.utm_term':            'Paid search keyword',
      'qp.utm_content':         'Ad / link variant',
      'qp.utm_id':              'Campaign id',
      'qp.utm_source_platform': 'Buying platform (DV360, SA360 …)',
      'qp.utm_creative_format': 'Creative format',
      'qp.utm_marketing_tactic': 'Targeting tactic (remarketing …)',
      'paid_click_source':       'Ad network of a click id, only without C0004',
      'utm_source':   'utm_source in utag_data (Pararius Office)',
      'utm_medium':   'utm_medium in utag_data (Pararius Office)',
      'utm_campaign': 'utm_campaign in utag_data (Pararius Office)',
      'gclid':        'Google Ads click id (Pararius Office)',
      'gbraid':       'Google Ads click id, app-to-web (Office)',
      'wbraid':       'Google Ads click id, web-to-app (Office)',
      'fbclid':       'Meta click id (Pararius Office)',
      'msclkid':      'Microsoft Ads click id (Pararius Office)',
      'ttclid':       'TikTok click id (Pararius Office)',
      'li_fat_id':    'LinkedIn click id (Pararius Office)',
      'rdt_cid':      'Reddit click id (Pararius Office)'
    }},
    // ─────────────────────────────────────────────────────────────────────────
    // SCOPED GROUP. These are Reddit's own pixel parameters as they appear on the
    // wire, and they only apply to rows from the rp.gif endpoint.
    //
    // Scoping is not cosmetic. 'event', 'id', 'ts' and 'v' are far too generic to
    // catalogue globally: a UDO that happened to carry its own 'id' would be
    // silently filed under Reddit and shown with a Reddit label. Because this
    // group declares a scope, its keys are only ever recognised on an rp.gif hit,
    // and they are ticked under a qualified id ('rdt_wire:event') so they cannot
    // collide with a same-named attribute elsewhere.
    // ─────────────────────────────────────────────────────────────────────────
    { name: 'Reddit pixel (on the wire)', id: 'rdt_wire', scope: { endpoint: ['rp.gif'] },
      keys: [
        'event', 'id', 'uuid', 'click_id', 'em', 'external_id',
        'm.conversionId', 'm.*',
        'integration', 'partner', 'opt_out', 'esurl',
        'ts', 'v', 'sh', 'sw', 'db',
        // Sent alongside m.* on live conversion hits.
        'category', 'name',
        // The POST /rp body carries more than the rp.gif query string ever did.
        // These are on every one of the 28 captured hits; the mobile-ad id
        // fields are always empty on web, and are catalogued so that an empty
        // 'aaid' reads as "web, as expected" rather than as an unknown key.
        'aaid', 'idfa', 'partner_version', 'drfr',
        // Named but unlabelled — see the note in the Meta group. Present and
        // empty on every captured hit, so there is nothing to infer from.
        'dpm', 'dpcc', 'dprc', 'mthd', 'pm'
      ], labels: {
        'event':          'Reddit event name',
        'id':             'Reddit advertiser / pixel id',
        'uuid':           'Reddit visitor id (_rdt_uuid cookie)',
        'click_id':       'Reddit click id (from _rdt_cid)',
        'em':             'Hashed email — advanced matching',
        'external_id':    'Your own user id — advanced matching',
        'm.conversionId': 'Conversion id — dedupes against the CAPI',
        'm.*':            'Other event metadata (value, currency …)',
        'integration':    'Reporting integration name',
        'partner':        'Reporting partner — TEALIUM if Tealium-fired',
        'opt_out':        'Opt-out flag (1 = do not track)',
        'esurl':          'Event source URL',
        'ts':             'Client timestamp (epoch ms)',
        'v':              'Reddit pixel version',
        'sh':             'Screen height reported to Reddit',
        'sw':             'Screen width reported to Reddit',
        'db':             'Reddit pixel diagnostics flags',
        'category':       'Product category sent to Reddit',
        'name':           'Product name sent to Reddit',
        'aaid':           'Android ad id — empty on web',
        'idfa':           'iOS ad id — empty on web',
        'partner_version': 'Version of the reporting partner integration',
        'drfr':           'Document referrer'
      }},
    // ─────────────────────────────────────────────────────────────────────────
    // The remaining scoped groups follow the same rule as Reddit's: these are
    // the VENDOR's parameter names as they appear on the wire, recognised only
    // on that vendor's endpoint. Several of them collide across vendors — 'v',
    // 'id', 'ev', 'ec', 'r' and 'sid' each mean something different to Meta,
    // UET and GA4 — and scoping is what keeps a Meta label off a GA4 hit.
    //
    // Only parameters whose meaning is documented or unambiguous are labelled.
    // Anything else is left out of the catalogue entirely rather than guessed
    // at: it still shows up in the Uncatalogued block, where it is honest.
    // ─────────────────────────────────────────────────────────────────────────
    { name: 'Meta pixel (on the wire)', id: 'fb_wire', scope: { endpoint: ['fb/tr'] },
      keys: [
        'id', 'ev', 'eid', 'dl', 'rl', 'if', 'ts', 'sw', 'sh', 'v', 'r', 'ec',
        'fbp', 'fbc', 'it', 'coo', 'rqm', 'cd[*', 'ud[*',
        // Seen on live hits. 'a' is the one worth reading of these: it names
        // Tealium as the thing that fired the pixel, which is how you tell a
        // Tealium-fired Meta hit from one hardcoded in the page.
        'a', 'cdl', 'ler', 'plt', 'tz',
        // Advanced-matching siblings of ud[*, seen on live hits once the pixel
        // had an email to match on. Sourced from fbevents.js itself (module
        // signalsFBEventsUserDataParams and the params class that appends
        // "nc"+key), not from a blog: 'cud' is censoredUserDataFormat, 'ncud'
        // is the normalised variant behind the send_normalized_ud_format
        // guardrail, 'aud' is alternateUserData. The censor maps digits to #,
        // lower-case to *, upper-case to ^, anything else to ~ — so a cud[em]
        // of 64 #/* characters means Tealium handed the pixel an email that
        // was ALREADY SHA-256 hashed. The mask is Meta's, not this script's
        // redaction. Same source also emits cudff/udff/audff (form-field
        // automatic matching), udwv, udai and ped; not catalogued until seen.
        'cud[*', 'ncud[*', 'aud[*',
        // Set by Meta's Event Setup Tool rule engine (read back as cs_est /
        // est_source in openbridge3.js). A hit carrying it was created by the
        // codeless EST, not by a Tealium tag — the thing to check when Meta
        // shows an event nobody configured.
        'cs_est',
        // ── UNLABELLED ON PURPOSE ────────────────────────────────────────
        // Researched, not guessed. These, and the equivalents in the UET, Google
        // Ads, GA4 and GTM groups below, are absent from every primary source:
        // Meta's pixel reference, Microsoft's UET parameter table, the gtag.js
        // parameter reference, and Google's own server-side "internal
        // parameters" page — which lists names and types but publishes no
        // description column at all.
        //
        // Pages that DO define them ("bo = byte order", "sv = server version",
        // "o = offset or counter") are inferring from a sample URL and say so if
        // you read them closely. Copying that in would turn somebody's guess
        // into something that looks authoritative inside a debugger, which is
        // the one thing this catalogue must not do. They stay catalogued,
        // ticked and visible under their real names, with no invented meaning.
        //
        // If you find a real source, this is the place to fix it.
        'aems', 'iw', 'o', 'tm',
        // 38 parameters on a single hit, each a short feature-flag code, so they
        // get one wildcard rather than 38 checkboxes. Off by default — see the
        // note above DEFAULT_ON.
        'expv2[*'
      ], labels: {
        'id':   'Meta pixel id',
        'ev':   'Meta event name (PageView, Purchase, …)',
        'eid':  'Event id — dedupes against the CAPI',
        'dl':   'Page URL',
        'rl':   'Referrer URL',
        'if':   'Fired inside an iframe',
        'ts':   'Client timestamp (epoch ms)',
        'sw':   'Screen width reported to Meta',
        'sh':   'Screen height reported to Meta',
        'v':    'Meta pixel version',
        'r':    'Pixel release channel (stable, …)',
        'ec':   'Event count — nth from this pixel this page',
        'fbp':  'Meta browser id (the _fbp cookie value)',
        'fbc':  'Meta click id (_fbc cookie, from fbclid)',
        'it':   'Pixel initialisation time (epoch ms)',
        'coo':  'First-party cookie use enabled',
        'rqm':  'Transport the pixel chose (GET / POST)',
        'cd[*': 'Custom data — value, currency, content_ids …',
        'ud[*': 'Advanced matching — hashed em, ph, fn, id …',
        'cud[*': 'Censored raw ud value (# digit, * a-z, ^ A-Z)',
        'ncud[*': 'Censored ud value, after normalisation',
        'aud[*': 'Advanced matching — alternate-normalised copy',
        'cs_est': 'Fired by Meta Event Setup Tool, not by a tag',
        'a':    'Agent that fired it (tmtealium = Tealium)',
        'cdl':  'Cookie-deprecation label; API_unavailable = none',
        'ler':  'Last external referrer',
        'plt':  'Page load time (ms)',
        'tz':   'Timezone offset from UTC (minutes)',
        'expv2[*': 'Meta feature-flag vector, ~38 codes per hit'
      }},
    // Meta's Conversions API Gateway — the SERVER-SIDE twin of the pixel above.
    // The pixel's own openbridge3 plugin POSTs a JSON copy of each event to a
    // gateway the advertiser runs on AWS, which forwards it to Meta over the
    // Conversions API. Both legs carry the SAME event_id, and that is the whole
    // point of watching this endpoint: if the browser pixel and the gateway
    // disagree on event_id, Meta counts the conversion twice.
    //
    // Nothing here shares a name with the browser pixel's parameters — the
    // gateway speaks flattened JSON ('fb.pixel_id', not 'id') — so it gets its
    // own group rather than being folded into the Meta one.
    //
    // Where the gateway address comes from, which is the part worth knowing when
    // you go looking for who set this up: NOT from Tealium. Meta's own pixel
    // config, connect.facebook.net/signals/config/<pixel id>, carries an
    // 'openbridge' block naming the endpoint, a fallbackDomain, alwaysRetry, and
    // a blocklist of event names the gateway is not sent. It is configured in
    // Events Manager, and the pixel obeys it without the page knowing.
    //
    // 'cee' is read straight from that block: openbridge3.js appends cee=no when
    // the endpoint's enrichmentDisabled is true, and appends nothing otherwise.
    { name: 'Meta CAPI Gateway (on the wire)', id: 'fbcapi_wire', scope: { endpoint: ['fb_capi'] },
      keys: [
        'cee', 'event_name', 'event_id', 'fb.pixel_id', 'fb.fbp', 'fb.fbc',
        'website_context.location', 'website_context.referrer',
        'website_context.isInIFrame',
        // Advanced matching, and the alternate-normalisation copy of it — the
        // server-side counterparts of the pixel's ud[* and aud[* parameters.
        'fb.advanced_matching.*', 'fb.alternative_advanced_matching.*',
        // Event payload. custom_data.* mirrors what the pixel sends in cd[*.
        'custom_data.*', 'conversion_value.value', 'conversion_value.currency',
        'fb.search_string', 'fb.dynamic_product_ads.content_ids',
        'fb.dynamic_product_ads.content_type',
        // Meta's automatic page-scraping feature, which reports what it inferred
        // from the page rather than what a tag told it.
        'smart_setup.*'
      ], labels: {
        'cee':          'cee=no — gateway enrichment is disabled',
        'event_name':   'Meta event name (PageView, Search, …)',
        'event_id':     'Event id — MUST match the browser pixel eid',
        'fb.pixel_id':  'Meta pixel id the gateway forwards to',
        'fb.fbp':       'Meta browser id (_fbp), passed server-side',
        'fb.fbc':       'Meta click id (_fbc), passed server-side',
        'website_context.location':   'Page URL the event happened on',
        'website_context.referrer':   'Referrer of that page',
        'website_context.isInIFrame': 'Whether the page was framed',
        'fb.advanced_matching.*':             'Advanced matching — hashed em, external_id …',
        'fb.alternative_advanced_matching.*': 'Advanced matching, alternate-normalisation copy',
        'custom_data.*':            'Event params — value, currency, content_ids …',
        'conversion_value.value':   'Conversion value',
        'conversion_value.currency':'Currency of the conversion value',
        'fb.search_string':         'Search term, on Search events',
        'fb.dynamic_product_ads.content_ids':  'Listing ids for dynamic ads',
        'fb.dynamic_product_ads.content_type': 'Dynamic ads content type',
        'smart_setup.*': 'Auto-detected by Meta from the page, not a tag'
      }},
    // OpenAI's advertising pixel, oaiq. Loaded as bzrcdn.openai.com/sdk/oaiq.min.js
    // and posting batches to bzr.openai.com/v1/sdk/events.
    //
    // Unlike every other vendor here it does NOT send one request per event. It
    // queues events and flushes a JSON envelope holding several at once, so the
    // 'ec' query parameter says how many are inside. The capture splits that
    // envelope into one row per event — see eventsFromJSON — which is why the
    // keys below are a single event's, not an array's.
    //
    // Every key is taken from the SDK's own source, so the ones never yet seen
    // firing are named on the same footing as the ones that were.
    //
    // The event names the SDK will send, from its own table: appointment_scheduled,
    // checkout_started, contents_viewed, custom, items_added, lead_created,
    // order_created, page_viewed, registration_completed, subscription_created,
    // trial_started. Two more are internal — openai::sdk_init when the SDK starts
    // and oai::diagnostic, which reports on the SDK rather than on the visitor.
    //
    // 'user' is advanced matching, bucketed by WHERE the SDK got each value:
    //   in  you passed it in yourself when initialising the pixel
    //   fm  it was scraped out of a form field on the page
    //   ht  it was scraped out of the page HTML
    //   js  it was read from a JavaScript variable
    // Inside a bucket the wire keys are em, ph, eid, fn, ln, co, ct, rg and pc,
    // all SHA-256. The three scraped buckets only fill when automatic advanced
    // matching is on, which 'data.config.automatic_advanced_matching' reports —
    // so those are the keys to look at when you need to know what the pixel took
    // off a page without being asked.
    { name: 'OpenAI pixel (on the wire)', id: 'openai_wire', scope: { endpoint: ['openai'] },
      keys: [
        // Query string.
        'pid', 'st', 'sv', 't', 'ec',
        // Envelope, inherited by every event split out of the batch.
        'obref', 'oppref',
        // One event.
        'type', 'custom_event_name', 'timestamp_ms', 'id', 'source_url',
        'referrer_url', 'opt_out',
        // Event payload. Which of these is present depends on data.type:
        // contents and plan_enrollment carry 'contents', plan_enrollment and
        // custom carry 'plan_id', customer_action carries neither.
        'data.type', 'data.amount', 'data.currency', 'data.plan_id',
        'data.contents',
        // Advanced matching.
        'user.in.*', 'user.fm.*', 'user.ht.*', 'user.js.*',
        // The oai::diagnostic event, which measures the SDK and not the visitor.
        'data.schema_version', 'data.consent',
        'data.config.automatic_advanced_matching', 'data.dropped_event_count',
        'data.dropped_event_details', 'data.dropped_event_reason_counts.*',
        'data.dropped_event_name_counts.*', 'data.dropped_event_phase_counts.*',
        'data.is_first_visit_in_session', 'data.is_first_consent_grant_in_session',
        // Only appears if an envelope ever reaches the row unsplit.
        'events'
      ], labels: {
        'pid':               'OpenAI pixel id',
        'st':                'SDK type — oaiq-web is the browser SDK',
        'sv':                'OpenAI SDK version',
        't':                 'Request timestamp (epoch ms)',
        'ec':                'Events batched into this one request',
        'obref':             'OpenAI browser id (the __obref value)',
        'oppref':            'OpenAI click id (the __oppref value)',
        'type':              'Event name (page_viewed, order_created …)',
        'custom_event_name': 'Your own name, only when type is custom',
        'timestamp_ms':      'When the event happened (epoch ms)',
        'id':                'Event id — dedupes against the server API',
        'source_url':        'Page URL the event happened on',
        'referrer_url':      'Referrer of that page',
        'opt_out':           'Opt-out flag set on the event',
        'data.type':         'Payload shape — contents, customer_action …',
        'data.amount':       'Event value',
        'data.currency':     'Currency of amount (3-letter code)',
        'data.plan_id':      'Plan id, on subscription and trial events',
        'data.contents':     'Items — id, name, content_type, quantity …',
        'user.in.*':         'Advanced matching you supplied yourself',
        'user.fm.*':         'Advanced matching scraped from a form field',
        'user.ht.*':         'Advanced matching scraped from the HTML',
        'user.js.*':         'Advanced matching read from a JS variable',
        'data.schema_version': 'Diagnostic schema version',
        'data.consent':        'The consent state the SDK acted on',
        'data.config.automatic_advanced_matching': 'Is the SDK harvesting fields by itself',
        'data.dropped_event_count':   'Events the SDK refused to send',
        'data.dropped_event_details': 'Why — reason, code, field, count',
        'data.dropped_event_reason_counts.*': 'Dropped-event tally by reason',
        'data.dropped_event_name_counts.*':   'Dropped-event tally by event name',
        'data.dropped_event_phase_counts.*':  'Dropped-event tally by phase',
        'data.is_first_visit_in_session':        'First event of a new session',
        'data.is_first_consent_grant_in_session': 'Consent was granted this session',
        'events':            'Unsplit event batch — see the group note'
      }},
    // Snapchat's pixel, scevent.min.js, posting to tr.snapchat.com/p.
    //
    // Like OpenAI's it batches. One POST is {ctx:{…}, req:[…], u_scsid}: 'ctx' is
    // the page and browser, said once, and 'req' is a queue of items flushed
    // together. The capture splits req into a row per item with ctx inherited,
    // so the keys below are one item's plus the envelope's. Each item is ONE of:
    //   t    a pixel event — what snaptr('track', …) sent. Its fields are hoisted
    //        to the top level, so the event name is 'ev', not 't.ev'.
    //   pc   automatic advanced matching: emails and phone numbers the SDK
    //        hashed straight out of a form on the page, without being asked
    //   md   page metadata — button text on a click, the page's JSON-LD and
    //        Open Graph tags, whether the tab is visible
    //   log  an error the SDK reports about itself
    //   i    an empty ping, sent to tr6.snapchat.com, that exists to learn the
    //        visitor's IPv6 address. It is the whole reason that host appears.
    //
    // Every key is from the SDK source. Its parameter table maps the names you
    // pass in (price, currency, user_email …) onto the short wire names below,
    // and hashes the personal ones before they leave — u_hem is the SHA-256 of
    // what came in as user_email. A hashed value that starts with FFF is one the
    // SDK judged invalid (a malformed email, an age outside 1-129) and sent anyway.
    //
    // Event names, from the same table: PAGE_VIEW, SIGN_UP, VIEW_CONTENT,
    // ADD_CART, START_CHECKOUT, PURCHASE, SEARCH, SUBSCRIBE, LIST_VIEW, LOGIN,
    // SAVE, SHARE, START_TRIAL, CUSTOM_EVENT_1 to _5 and a dozen more app ones.
    { name: 'Snapchat pixel (on the wire)', id: 'snap_wire', scope: { endpoint: ['snap'] },
      keys: [
        // One event.
        'ev', 'pid', 'intg', 'cdid', 't', 'ae', 'del',
        'e_cur', 'e_pr', 'e_iids', 'e_ic', 'e_ni', 'e_tid', 'e_sm', 'e_ss', 'e_su',
        'e_desc', 'e_cs', 'e_dm', 'e_pia', 'e_lv', 'e_bds', 'br_id', 'et', 'du',
        // Identity. The cookies first, then advanced matching.
        'u_c1', 'u_sclid', 'u_scsid',
        'u_hem', 'u_hpn', 'u_hed', 'u_hmai', 'u_fn', 'u_ln', 'u_age', 'u_gd',
        'u_puid', 'u_ppid', 'u_pnid', 'ex_id', 'l_id', 'l_*', 'an_k', 'an_v',
        // Google tags the SDK found on the page — see the labels.
        'gat', 'gau', 'gac',
        // The other item kinds.
        'pc.u_hems', 'pc.u_hpns', 'pc.av', 'pc.*',
        'md.btx', 'md.btc', 'md.btff', 'md.psc', 'md.md', 'md.*',
        'log.name', 'log.message', 'log.*', 'i.pids',
        // Envelope, inherited by every item split out of the batch.
        'ctx.c1', 'ctx.ls', 'ctx.ss', 'ctx.sr', 'ctx.srs',
        'ctx.url', 'ctx.rf', 'ctx.ua', 'ctx.v', 'ctx.bt', 'ctx.t', 'ctx.pv',
        'ctx.sh', 'ctx.sw', 'ctx.mtp', 'ctx.bg', 'ctx.df', 'ctx.if', 'ctx.p',
        'ctx.ts', 'ctx.sps', 'ctx.d_*', 'ctx.huah', 'ctx.*',
        // Only appears if the batch reaches the row empty or unsplit.
        'req'
      ], labels: {
        'ev':        'Snap event name (PAGE_VIEW, SIGN_UP …)',
        'pid':       'Snap pixel id',
        'intg':      'Integration that sent it, when not the SDK',
        'cdid':      'Event id — dedupes against the CAPI',
        't':         'Test event flag',
        'ae':        'Auto event, not one a tag tracked',
        'del':       'Delay between queueing and sending (ms)',
        'e_cur':     'Currency (3-letter code)',
        'e_pr':      'Price / value',
        'e_iids':    'Item ids',
        'e_ic':      'Item category',
        'e_ni':      'Number of items',
        'e_tid':     'Transaction id',
        'e_sm':      'Sign-up method',
        'e_ss':      'Search string',
        'e_su':      'Success flag',
        'e_desc':    'Description',
        'e_cs':      'Customer status',
        'e_dm':      'Delivery method',
        'e_pia':     'Payment info available',
        'e_lv':      'Level',
        'e_bds':     'Brands',
        'br_id':     'Brand id',
        'et':        'Event tag',
        'du':        'Data use restriction',
        'u_c1':      'Snap browser id (_scid cookie)',
        'u_sclid':   'Snap click id (ScCid, from the ad click)',
        'u_scsid':   'Snap session id',
        'u_hem':     'Hashed email — advanced matching',
        'u_hpn':     'Hashed phone — advanced matching',
        'u_hed':     'Hashed email domain',
        'u_hmai':    'Hashed mobile ad id',
        'u_fn':      'Hashed first name',
        'u_ln':      'Hashed last name',
        'u_age':     'Hashed age',
        'u_gd':      'Gender',
        'u_puid':    'Partner user id',
        'u_ppid':    'Partner-provided id',
        'u_pnid':    'Partner id',
        'ex_id':     'Your own user id — external_id',
        'l_id':      'Lead id',
        'l_*':       'Location — city, region, postcode, country',
        'an_k':      'Which matching keys were supplied',
        'an_v':      'Wire names those keys became',
        'gat':       'Google tag ids found on the page',
        'gau':       'Google tag is configured with a user_id',
        'pc.u_hems': 'Emails hashed from a page form, unasked',
        'pc.u_hpns': 'Phones hashed from a page form, unasked',
        'pc.av':     'Which form-scraping method found them',
        'pc.*':      'Automatic advanced matching bookkeeping',
        'md.btx':    'Text of the button that was clicked',
        'md.btc':    'Classes of the button that was clicked',
        'md.btff':   'Form fields around that button',
        'md.psc':    'Tab visibility — 1 visible, 2 hidden',
        'md.md':     'Page metadata — JSON-LD, Open Graph …',
        'md.*':      'Other page metadata',
        'log.name':  'SDK error code',
        'log.message': 'SDK error message',
        'log.*':     'SDK error report detail',
        'i.pids':    'IPv6 ping — exists to learn your IPv6',
        'ctx.c1':    'Snap browser id (_scid cookie)',
        'ctx.ls':    'Snap click id (ScCid)',
        'ctx.ss':    'Snap session id',
        'ctx.sr':    'Snap server reference id',
        'ctx.srs':   'Where that reference id came from',
        'ctx.url':   'Page URL',
        'ctx.rf':    'Referrer',
        'ctx.ua':    'User agent',
        'ctx.v':     'Snap SDK version',
        'ctx.bt':    'Snap SDK build',
        'ctx.t':     'Test mode',
        'ctx.sh':    'Screen height',
        'ctx.sw':    'Screen width',
        'ctx.mtp':   'Touch points — 0 on a desktop',
        'ctx.bg':    'Tab was in the background',
        'ctx.df':    'Document had focus',
        'ctx.if':    'Page is inside an iframe',
        'ctx.p':     'Page timings — load, DCL, first paint …',
        'ctx.ts':    'Client timestamp (epoch ms)',
        'ctx.sps':   'Time since the page started (ms)',
        'ctx.d_*':   'Device from client hints — OS, model …',
        'ctx.huah':  'High-entropy client hints were readable',
        'ctx.*':     'Other page and browser context',
        'req':       'Event batch — empty when nothing queued'
      }},
    // TikTok's pixel, posting JSON to analytics.tiktok.com/api/v2/…. One request
    // is one event, no batching, so the body flattens straight onto these keys.
    //
    // Four endpoints share this group because they share the envelope:
    //   /pixel        the events a tag tracked — ttq.track('ViewContent', …) —
    //                 named in 'event'
    //   /pixel/act    events the SDK collected BY ITSELF, named in 'action' with
    //                 the trigger in auto_collected_properties.page_trigger. The
    //                 page's Open Graph tags ride along on these.
    //   /pixel/inter  engagement: clicks, scrolls and time on page, on leaving
    //   /pixel/perf   web-vitals timings
    // The last three are TikTok measuring the page on its own initiative. Turning
    // off automatic event collection in TikTok Events Manager is what stops them;
    // nothing in a Tealium tag does.
    //
    // 'signal_diagnostic_labels' is TikTok grading the identity it received: for
    // each of email and phone, raw or hashed, typed in or auto-detected, a label
    // saying whether it was there and whether it was valid. It is a report ON the
    // matching data, not the data — no address is in it.
    //
    // TikTok's automatic advanced matching reads form fields, page text AND, per
    // its own help centre, 'key website variables (e.g., window.dataLayer,
    // window.utag)'. On a Tealium site that means the UDO is a matching source,
    // so an email in utag_data can reach context.user hashed without any tag
    // mapping it there.
    { name: 'TikTok pixel (on the wire)', id: 'tiktok_wire', scope: { endpoint: ['tiktok'] },
      keys: [
        'event', 'action', 'trigger_event', 'event_id', 'message_id', 'is_onsite',
        'timestamp', 'partner', 'limited_data_use',
        // Event parameters, as passed to ttq.track().
        'properties.value', 'properties.currency', 'properties.content_id',
        'properties.content_type', 'properties.content_name', 'properties.contents',
        'properties.query', 'properties.*',
        // Identity.
        'context.user.anonymous_id', 'context.user.external_id',
        'context.user.sha256_email', 'context.user.sha256_phone_number',
        'context.user.*', 'context.ad.*',
        // Which pixel, which page, which session.
        'context.pixel.code', 'context.pixel.codes', 'context.pixel.runtime',
        'context.pixel.*',
        'context.page.url', 'context.page.referrer', 'context.page.load_progress',
        'context.page.*',
        'context.library.name', 'context.library.version',
        'context.session_id', 'context.pageview_id', 'context.variation_id',
        'context.index', 'context.sessions', 'context.userAgent',
        'context.device.platform', 'context.*',
        // What the SDK measured by itself.
        'auto_collected_properties.page_trigger',
        'auto_collected_properties.content_data.*',
        'auto_collected_properties.action_event',
        'auto_collected_properties.inter.ct', 'auto_collected_properties.inter.st',
        'auto_collected_properties.inter.pl',
        'auto_collected_properties.vc_properties.*',
        'auto_collected_properties.*',
        'signal_diagnostic_labels.*',
        '_inspection.*'
      ], labels: {
        'event':            'TikTok event name (ViewContent …)',
        'action':           'Auto event name — Pf is an SDK page report',
        'trigger_event':    'Event this IPv6 enrich rode in on',
        'event_id':         'Event id — dedupes against the Events API',
        'message_id':       'Unique id of this one request',
        'is_onsite':        'Page is a TikTok onsite page',
        'timestamp':        'Client timestamp (ISO 8601)',
        'partner':          'Reporting partner — Tealium, GTM …',
        'limited_data_use': 'Limited data use requested',
        'properties.value':        'Event value',
        'properties.currency':     'Currency (3-letter code)',
        'properties.content_id':   'Content / product id',
        'properties.content_type': 'Content type — product or product_group',
        'properties.content_name': 'Content / product name',
        'properties.contents':     'Items — content_id, quantity, price …',
        'properties.query':        'Search string',
        'properties.*':            'Other event parameters',
        'context.user.anonymous_id':  'TikTok browser id (_ttp cookie)',
        'context.user.external_id':   'Your own user id, hashed',
        'context.user.sha256_email':  'Hashed email — advanced matching',
        'context.user.sha256_phone_number': 'Hashed phone — advanced matching',
        'context.user.*':     'Other identity — supplied or auto-matched',
        'context.ad.*':       'Ad click context — ttclid, SDK env …',
        'context.pixel.code': 'TikTok pixel id',
        'context.pixel.codes': 'Every pixel id on the page, | separated',
        'context.pixel.runtime': 'Pixel runtime',
        'context.pixel.*':    'Other pixel bookkeeping',
        'context.page.url':   'Page URL',
        'context.page.referrer': 'Referrer',
        'context.page.load_progress': 'Document readyState when it fired',
        'context.page.*':     'Other page context',
        'context.library.name':    'TikTok SDK name',
        'context.library.version': 'TikTok SDK version',
        'context.session_id':   'TikTok session id',
        'context.pageview_id':  'TikTok page view id',
        'context.variation_id': 'SDK experiment variation',
        'context.index':        'Page index within the session',
        'context.sessions':     'Cookie-based session history',
        'context.userAgent':    'User agent',
        'context.device.platform': 'Platform',
        'context.*':            'Other context',
        'auto_collected_properties.page_trigger': 'What made the SDK collect this',
        'auto_collected_properties.content_data.*': 'Page metadata — Open Graph tags …',
        'auto_collected_properties.action_event': 'twt every 10s, pl on leave, or a timing',
        'auto_collected_properties.inter.ct': 'Clicks on the page',
        'auto_collected_properties.inter.st': 'Scrolls on the page',
        'auto_collected_properties.inter.pl': 'Time on page (ms)',
        'auto_collected_properties.vc_properties.*': 'Value / currency read off the page',
        'auto_collected_properties.*': 'Other auto-collected data',
        'signal_diagnostic_labels.*': 'Is email / phone present and valid',
        '_inspection.*':        'SDK self-diagnostics'
      }},
    // LinkedIn's Insight Tag, insight.min.js and its older build. Two endpoints,
    // and they are not the same kind of thing.
    //
    // /collect is the classic pixel: an image GET with the partner id in 'pid'.
    // On a plain page load it carries no conversion; a conversion adds
    // conversionId and, when the tag passes them, val, cur, oid and eventId.
    //
    // /wa/ is 'website actions', and it is the one worth reading. It posts the
    // page title, every page visit including SPA route changes, how long the
    // visitor dwelt, and on a click the clicked element's text, value and the
    // DOM path to it — automatic, whatever the tag was set up to send. The body
    // is base64 and usually gzipped too ('fmt' says which: g, b or a for plain
    // JSON), so the capture decodes it before reading; that is why these keys
    // are readable at all, where the discovery survey saw a single garbled one.
    { name: 'LinkedIn Insight (on the wire)', id: 'li_wire', scope: { endpoint: ['linkedin'] },
      keys: [
        // /collect.
        'pid', 'conversionId', 'val', 'cur', 'oid', 'type', 'eventId', 'tm',
        'li_fat_id', 'li_giant', 'li_adsId', 'pageLoadId', 'time', 'url', 'v',
        'fmt', 'error', 'href',
        // /wa/.
        'medium', 'signalType', 'signalSubType', 'pids', 'pageTitle', 'domain',
        'liFatId', 'liGiant', 'hem', 'websiteSignalRequestId', 'pageInstanceId',
        'scriptVersion', 'isTranslated', 'isLinkedInApp', 'isFilteredByClient',
        'dwellMs', 'pauseMs', 'dwellSegmentId',
        'domAttributes.innerText', 'domAttributes.elementValue',
        'domAttributes.tagName', 'domAttributes.formAction',
        'domAttributes.isFormSubmission', 'domAttributes.*',
        'innerElements', 'elementCrumbsTree', 'misc.*',
        // Only if a body could not be decoded.
        '_undecoded_body'
      ], labels: {
        'pid':          'LinkedIn partner id(s)',
        'conversionId': 'Conversion id — absent on a page view',
        'val':          'Conversion value',
        'cur':          'Conversion currency',
        'oid':          'Order id',
        'type':         'Conversion type (LEAD, PURCHASE …)',
        'eventId':      'Event id — dedupes against the CAPI',
        'tm':           'Tag manager source',
        'li_fat_id':    'LinkedIn click id (li_fat_id)',
        'li_giant':     'LinkedIn li_giant id',
        'li_adsId':     'LinkedIn first-party browser id',
        'pageLoadId':   'Id of this page load',
        'time':         'Client timestamp (epoch ms)',
        'url':          'Page URL',
        'v':            'Pixel protocol version',
        'fmt':          'Body format — g gzip, b base64, a JSON',
        'error':        'Tag error the Insight Tag reported',
        'href':         'Page or link the error / click was on',
        'medium':       'Transport — fetch, beacon or xhr',
        'signalType':   'PAGE_VISIT or CLICK',
        'signalSubType': 'DWELL on a time-on-page report',
        'pids':         'LinkedIn partner id(s)',
        'pageTitle':    'Page title',
        'domain':       'Site domain',
        'liFatId':      'LinkedIn click id (li_fat_id)',
        'liGiant':      'LinkedIn li_giant id',
        'hem':          'Hashed email — enhanced matching',
        'websiteSignalRequestId': 'Id of this website-actions request',
        'pageInstanceId': 'Id of this page view',
        'scriptVersion': 'Insight Tag version',
        'isTranslated': 'Page was machine-translated',
        'isLinkedInApp': 'Inside the LinkedIn in-app browser',
        'isFilteredByClient': 'Click dropped by the tag itself',
        'dwellMs':      'Time on page in this segment (ms)',
        'pauseMs':      'Hidden time before this segment (ms)',
        'dwellSegmentId': 'Dwell segment number',
        'domAttributes.innerText':    'Text of the clicked element',
        'domAttributes.elementValue': 'Value of the clicked element',
        'domAttributes.tagName':      'Tag of the clicked element',
        'domAttributes.formAction':   'Action of the form it belongs to',
        'domAttributes.isFormSubmission': 'Click submits a form',
        'domAttributes.*':  'Other clicked-element attributes',
        'innerElements':    'Elements inside the clicked one',
        'elementCrumbsTree': 'DOM path to the clicked element',
        'misc.*':           'Insight Tag internals',
        '_undecoded_body':  'Body the capture could not decode'
      }},
    { name: 'Awin conversion (on the wire)', id: 'awin_wire', scope: { endpoint: ['awin'] },
      keys: [
        'tt', 'tv', 'merchant', 'amount', 'cr', 'ref', 'parts', 'ch', 'vc',
        'testmode', 'cks', 'pt'
      ], labels: {
        'tt':       'Tracking type — ns = new sale',
        'tv':       'Awin tracking version (2 = image tag)',
        'merchant': 'Awin advertiser id',
        'amount':   'Commissionable order value',
        'cr':       'Currency of amount',
        'ref':      'Your order reference — deduplicates the sale',
        'parts':    'Commission group breakdown — GROUP:amount',
        'ch':       'Attributed channel (aw = affiliate)',
        'vc':       'Voucher code used',
        'testmode': 'Test mode (1 = not booked as a real sale)',
        'cks':      'Awin click reference (the awc value)',
        'pt':       'Product-level tracking string (AW:P|…)'
      }},
    { name: 'Microsoft UET (on the wire)', id: 'uet_wire', scope: { endpoint: ['uet'] },
      keys: [
        'ti', 'evt', 'ea', 'ec', 'el', 'ev', 'gv', 'gc', 'Ver', 'mid', 'sid',
        'vid', 'p', 'r', 'tl', 'lt', 'sw', 'sh', 'msclkid', 'prodid',
        'pagetype', 'asc', 'uach',
        // From live hits. 'tcf' is the useful one — it spells out the consent
        // state UET actually acted on, which 'asc' only summarises.
        'tcf', 'lg', 'rn',
        // Named but unlabelled — see the note in the Meta group.
        'bo', 'tm', 'cdb', 'src', 'vids', 'pi', 'sc', 'sv'
      ], labels: {
        'ti':      'UET tag id',
        'evt':     'Hit type — pageLoad, custom, …',
        'ea':      'Event action',
        'ec':      'Event category',
        'el':      'Event label',
        'ev':      'Event value',
        'gv':      'Revenue / goal value',
        'gc':      'Currency of gv',
        'Ver':     'UET library version',
        'mid':     'Message id — unique per hit',
        'sid':     'UET session id',
        'vid':     'UET visitor id',
        'p':       'Page URL',
        'r':       'Referrer URL',
        'tl':      'Page title',
        'lt':      'Page load time (ms)',
        'sw':      'Screen width reported to UET',
        'sh':      'Screen height reported to UET',
        'msclkid': 'Microsoft click id',
        'prodid':  'Product id — remarketing (ecomm_prodid)',
        'pagetype':'Page type — remarketing (ecomm_pagetype)',
        'asc':     'Consent Mode · ad_storage (G=grant, D=deny)',
        'uach':    'User-agent client hints',
        'tcf':     'Consent UET acted on — gdpr=Y/N, as/ms=G|D',
        'lg':      'Browser language',
        'rn':      'Cache buster'
      }},
    // Clarity uploads a JSON body whose envelope is a POSITIONAL ARRAY, not an
    // object: 'e' is [version, sequence, start, duration, projectId, userId,
    // sessionId, pageNum, …]. There is no key per field to catalogue, so the
    // top-level members are all that can be named here. The value of this entry
    // is seeing THAT Clarity uploaded and how big the payload was — for the
    // contents, read the array positionally or use Clarity's own debug mode.
    { name: 'Clarity upload (on the wire)', id: 'clarity_wire', scope: { endpoint: ['clarity'] },
      keys: ['e', 'a', 'p', 'd'], labels: {
        'e': 'Envelope [ver,seq,start,dur,proj,user,sess,page]',
        'a': 'Analytics events in the upload',
        'p': 'Playback (session recording) events',
        'd': 'Dimension / metadata entries'
      }},
    { name: 'Google Ads (on the wire)', id: 'gads_wire', scope: { endpoint: ['gads'] },
      keys: [
        'label', 'value', 'currency_code', 'oid', 'data', 'gtm', 'gcs', 'gcd',
        'dma', 'dma_cps', 'npa', 'auid', 'gclaw', 'gad_source',
        'ct_cookie_present', 'random', 'cv', 'fst', 'url', 'ref', 'tiba',
        'u_h', 'u_w', 'u_tz', 'frm',
        // From live hits.
        'en', 'is_vtc', 'pscdl', 'tag_exp', 'hn', 'bg',
        // Named but unlabelled — see the note in the Meta group.
        'cid', 'ipr', 'rmt_tld', 'guid', 'async', 'fmt', 'rfmt', 'ept', 'rcb',
        '_tu', 'tcfd',
        // User-Agent Client Hints: the browser fingerprint Google now collects in
        // place of the UA string. Eight parameters on every hit, identical across
        // Google Ads and GA4, and never the answer to a tagging question — so
        // catalogued and named, but off by default.
        'uaa', 'uab', 'uafvl', 'uamb', 'uam', 'uap', 'uapv', 'uaw',
        // The /ccm/collect and /rmkt/collect endpoints. These carry GA4-style
        // names on a Google ADS hit, which is exactly why they are scoped: 'tid'
        // here is an AW- conversion id, not a G- measurement id.
        'tid', 'dl', 'dr', 'dt', 'rnd', 'scrsrc', 'tfd', 'ep.*',
        // Named but unlabelled — see the note in the Meta group.
        'apvc', 'ae', 'navt', 'tft', 'tids', 'gcu', 'gcp', 'gap.fsrc',
        // The /ccm/form-data endpoint — enhanced conversions for leads. This is
        // the only Google Ads leg that carries a hashed email, so 'em' here is
        // the parameter to check when enhanced conversions are not matching.
        'ec_mode', 'em', 'emd', 'ecsid', 'ecsid2',
        // The Google Ads click-id family as /ccm/form-data spells it.
        'gclaw_src', 'gclgs', 'gclst', 'gcllp',
        // Named but unlabelled — see the note in the Meta group.
        'did', 'gdid'
      ], labels: {
        'ec_mode':           'Enhanced conversions mode (c = code-supplied)',
        'em':                'Hashed email for enhanced conversions',
        'emd':               'Enhanced-conversion match data alongside em',
        'ecsid':             'Enhanced-conversion session id',
        'ecsid2':            'Second enhanced-conversion session id',
        'gclaw_src':         'Where the gclaw click id was read from',
        'gclgs':             'Google Ads click id, gs variant',
        'gclst':             'Google Ads click id timestamp',
        'gcllp':             'Google Ads click id, landing-page variant',
        'label':             'Conversion label — the AW-xxxxx/label pair',
        'value':             'Conversion value',
        'currency_code':     'Currency of value',
        'oid':               'Order / transaction id — dedupes conversion',
        'data':              'Custom conversion params (key=value)',
        'gtm':               'Google tag container version',
        'gcs':               'Consent Mode signal — ad/analytics bits',
        'gcd':               'Consent Mode detail — per-purpose + defaults',
        'dma':               'EEA / DMA rules apply (1 = yes)',
        'dma_cps':           'DMA consent-per-service state',
        'npa':               'Non-personalised ads (1 = yes)',
        'auid':              'Google Ads first-party click id (_gcl_au)',
        'gclaw':             'Google Ads click id (gclid) from the URL',
        'gad_source':        'Ad source from the landing URL',
        'ct_cookie_present': 'Conversion-tracking cookie was present',
        'random':            'Cache buster',
        'cv':                'Conversion tag version',
        'fst':               'First-seen timestamp for this tag',
        'url':               'Page URL',
        'ref':               'Referrer URL',
        'tiba':              'Page title',
        'u_h':               'Screen height reported to Google',
        'u_w':               'Screen width reported to Google',
        'u_tz':              'Timezone offset (minutes)',
        'frm':               'Fired inside a frame',
        'en':                'gtag event — gtag.config on load, conversion',
        'is_vtc':            'View-through conversion (1 = yes, no click)',
        'pscdl':             'Privacy Sandbox cookie-deprecation label',
        'tag_exp':           'Google tag experiment ids for this hit',
        'hn':                'Host that served the conversion tag',
        'bg':                'Legacy conversion iframe background colour',
        'uaa':               'Client hint · CPU architecture',
        'uab':               'Client hint · CPU bitness',
        'uafvl':             'Client hint · brand and full version list',
        'uamb':              'Client hint · mobile (1 = yes)',
        'uam':               'Client hint · device model',
        'uap':               'Client hint · platform',
        'uapv':              'Client hint · platform version',
        'uaw':               'Client hint · WoW64',
        'tid':               'Google Ads conversion id (AW-…)',
        'dl':                'Page URL',
        'dr':                'Referrer URL',
        'dt':                'Page title',
        'rnd':               'Cache buster',
        'scrsrc':            'Host of the sending script — names the TMS',
        'tfd':               'Time from page load to this hit (ms)',
        'ep.*':              'Event parameter — e.g. ep.ads_data_redaction'
      }},
    // GTM's telemetry ping. Worth cataloguing on a Tealium site for one reason:
    // 'id' names the container and 'tr'/'ti' list the tag features it is running,
    // so this row answers "is something OTHER than Tealium managing tags here".
    { name: 'GTM diagnostics (on the wire)', id: 'gtm_wire', scope: { endpoint: ['gtm'] },
      keys: [
        'id', 'e', 'tag_exp', 'gtm', 'cv', 'rv', 'tc', 'z',
        // Named but unlabelled — see the note in the Meta group.
        'v', 't', 'pid', 'es', 'eid', 'u', 'h', 'tr', 'ti', 'ut',
        // The /td ping. Same container talking about itself on a second path, so
        // the parameters live here rather than in a group of their own.
        'seq', 'exp', 'dl', 'tdp', 'frm', 'rtg',
        // Named but unlabelled — see the note in the Meta group.
        'slo', 'hlo', 'lst', 'bt', 'ct', 'jsp', 'pcid'
      ], labels: {
        'id':      'Container / tag id (AW-…, G-…, GTM-…)',
        'e':       'What is reported — gtm.init on load',
        'tag_exp': 'Google tag experiment ids for this hit',
        'gtm':     'Google tag container version',
        'cv':      'Container version',
        'rv':      'Container release version',
        'tc':      'Tag count in the container',
        'z':       'Cache buster',
        'seq':     'Sequence number of this ping on the page',
        'exp':     'Google tag experiment ids for this hit',
        'dl':      'Page URL',
        'tdp':     'Diagnostics payload — container id, then tag ids',
        'frm':     'Fired inside a frame',
        'rtg':     'Remarketing tag id the container is running'
      }},
    // PromptWatch posts JSON, so these keys are the FLATTENED body: the nested
    // 'payload' object arrives as payload.href, payload.referrer and so on, and
    // those dotted names are what the row actually carries.
    { name: 'PromptWatch (on the wire)', id: 'pw_wire', scope: { endpoint: ['promptwatch'] },
      keys: [
        'project_id', 'action', 'version',
        'payload.href', 'payload.referrer', 'payload.locale', 'payload.timezone'
      ], labels: {
        'project_id':        'PromptWatch project the hit is written to',
        'action':            'What is being reported — the event name',
        'version':           'Client library version',
        'payload.href':      'Page URL',
        'payload.referrer':  'Referrer URL',
        'payload.locale':    'Browser locale',
        'payload.timezone':  'Browser timezone'
      }},
    // Google Ad Manager's ad request, as GPT sends it. Labels only where the
    // meaning is documented or obvious from the value; the screen/viewport block
    // (u_*, biw, bih, scr_*, adxs, adys) is fingerprint-grade noise and is
    // catalogued but off by default, see WIRE_NOISE.
    { name: 'Google Ad Manager (on the wire)', id: 'gam_wire', scope: { endpoint: ['gam'] },
      keys: [
        'iu_parts', 'enc_prev_ius', 'prev_iu_szs', 'fluid',
        'gdpr', 'gdpr_consent', 'correlator', 'pvsid', 'eid', 'output',
        'gdfp_req', 'vrg', 'ptt', 'impl', 'ifi', 'dids', 'adfs', 'sfv', 'sc',
        'cookie_enabled', 'abxe', 'dt', 'lmt', 'btvi', 'ucis', 'oid',
        'adxs', 'adys', 'biw', 'bih', 'scr_x', 'scr_y',
        'u_his', 'u_h', 'u_w', 'u_ah', 'u_aw', 'u_cd', 'u_sd', 'u_tz'
      ], labels: {
        'iu_parts':       'Ad-unit path segments, deduplicated',
        'enc_prev_ius':   'Ad-unit paths per slot, as indexes into iu_parts',
        'prev_iu_szs':    'Slot sizes requested, per slot',
        'fluid':          'Fluid (native) size per slot',
        'gdpr':           'IAB TCF applies (1 = in scope)',
        'gdpr_consent':   'IAB TCF consent string',
        'correlator':     'Page-view correlator shared by all slots',
        'pvsid':          'GPT page-view id',
        'eid':            'Google experiment ids',
        'vrg':            'GPT release',
        'impl':           'Request mode (fifs = friendly iframe, single)',
        'dt':             'Request time (epoch ms)',
        'lmt':            'Document last-modified (epoch s)',
        'u_tz':           'Timezone offset from UTC (minutes)'
      }},
    // Dignify's widget-config POST body, flattened like PromptWatch's.
    { name: 'Dignify chat (on the wire)', id: 'dignify_wire', scope: { endpoint: ['dignify'] },
      keys: [
        'publicKey', 'context.pageUrl', 'context.pageTitle', 'context.referrer'
      ], labels: {
        'publicKey':         'Widget public key (site / account)',
        'context.pageUrl':   'Page URL',
        'context.pageTitle': 'Page title',
        'context.referrer':  'Referrer URL'
      }},
    // Addrevenue (Nordic affiliate/CPA network). Everything track.js and
    // mastertag.js call shares this one group — the conversion POST to /t, the
    // keep-alive to /ajax/heartbeat, and the four GET lookups that resolve the
    // advertiser, the channel and the partner tag set. Their fields are subsets
    // of one another with the same meaning throughout, so one label each covers
    // every endpoint and the row's vendor text says which one was hit.
    { name: 'Addrevenue (on the wire)', id: 'addrevenue_wire', scope: { endpoint: ['addrevenue'] },
      keys: [
        'value', 'currency', 'orderId', 'type', 'url', 'advertiserId',
        'channelId', 'clickId', 'version', 'fromTrackJs',
        // The rest of what sendEvent() attaches to a /t conversion when it has
        // them: the market, the click identifiers it carried in from the ad
        // platforms, and the discount / cross-device codes it resolves a channel
        // from. Absent on most hits — present on the ones that matter.
        'market', 'clickRef', 'affiliateGclid', 'affiliateUtmSource',
        'wctid', 'gclid', 'gbraid', 'wbraid',
        'discountCodes', 'crossDeviceId', 'shopifyEvent',
        // Query parameters of the lookup endpoints.
        'code'
      ], labels: {
        'value':        'Order / conversion value',
        'currency':     'Currency of value',
        'orderId':      'Your order reference — dedupes the conversion',
        'type':         'Addrevenue event type (sale, heartbeat, …)',
        'url':          'Page URL that triggered the hit',
        'advertiserId': 'Addrevenue advertiser id',
        'channelId':    'Addrevenue channel (affiliate/publisher) id',
        'clickId':      'Addrevenue click id — ties conversion to click',
        'version':      'Addrevenue tracking script version',
        'fromTrackJs':  'Sent client-side by track.js, not server-side',
        'market':          'Addrevenue market the advertiser is set to',
        'clickRef':        'Publisher click reference, returned on the sale',
        'affiliateGclid':  'gclid captured on the affiliate click',
        'affiliateUtmSource': 'utm_source captured on the affiliate click',
        'wctid':           'Awin click id carried into the conversion',
        'gclid':           'Google Ads click id on the landing URL',
        'gbraid':          'Google Ads click id, app-to-web',
        'wbraid':          'Google Ads click id, web-to-app',
        'discountCodes':   'Discount codes used — Addrevenue maps a channel',
        'crossDeviceId':   'Cross-device id — the other way to a channel',
        'shopifyEvent':    'Raw Shopify event, only on Shopify integrations',
        'code':            'Discount code being looked up'
      }},
    // Thribee (Lifull Connect — the group behind Trovit, Mitula and Nestoria).
    // Named for the brand you buy from, but everything on the wire still says
    // Trovit: the library is analytics.trovit.com/trovit-analytics.js and the
    // global is window.ta, aliased through TrovitAnalyticsObject.
    //
    // Every key below comes from reading that library (js-1.2.0, 3.3KB, captured
    // whole from a rentaroof session), not from a blog and not from a sample URL.
    // The library builds the query string itself in one function, so the full
    // parameter set is knowable without ever seeing a hit — which is just as
    // well, because no Thribee hit has been captured yet. See the endpoint entry
    // for why.
    { name: 'Thribee / Trovit (on the wire)', id: 'thribee_wire', scope: { endpoint: ['thribee'] },
      keys: [
        'cod', '_c', '_v', 'sid', '_dc', '_sr', '_t', '_sv', '_z', 'lbl', 'url',
        'sadid',
        // Computed by the library's pageview branch and then thrown away: in
        // js-1.2.0 'pageview' builds these six and breaks WITHOUT sending. They
        // are catalogued so that if Thribee ever ships a version that does send
        // a pageview, it arrives named rather than as six uncatalogued keys.
        'ref', 'ttl', 'sr', 'vp', 'ul', 'de'
      ], labels: {
        'cod':   'Always conversion_tracking — the only mode',
        '_c':    'Country code from ta(init) — uk on rentaroof',
        '_v':    'Second ta(init) argument; always 1 so far',
        'sid':   'Thribee account id — the hash from ta(init)',
        '_dc':   'true = came from a referrer off this domain',
        '_sr':   'Attributed source — referrer host | utm_source',
        '_t':    'Conversion type (lead, viewPhone, register, …)',
        '_sv':   'Thribee library version (js-1.2.0)',
        '_z':    'Cache-buster timestamp (epoch ms)',
        'lbl':   'Label — the type, plus | customType on custom',
        'url':   'Page URL the conversion happened on',
        'sadid': 'Listing id, from the adId option on ta(send)',
        'ref':   'Referrer — pageview only, never actually sent',
        'ttl':   'Page title (pageview only — never actually sent)',
        'sr':    'Screen size WxH — pageview only, never sent',
        'vp':    'Viewport size WxH — pageview only, never sent',
        'ul':    'Browser language — pageview only, never sent',
        'de':    'Document charset — pageview only, never sent'
      }},
    { name: 'GA4 (on the wire)', id: 'ga4_wire', scope: { endpoint: ['ga4'] },
      keys: [
        'en', 'tid', 'v', 'cid', 'sid', 'sct', 'seg', '_p', '_s', 'uid',
        'dl', 'dr', 'dt', 'ul', 'sr', 'cu', '_et', '_ee', '_fv', '_ss', '_nsi',
        'gcs', 'gcd', 'dma', 'dma_cps', 'npa', 'gtm', 'ir', 'tt', '_dbg',
        'pscdl', 'frm', '_eu', 'ep.*', 'epn.*', 'up.*', 'upn.*', 'pr*', 'sst.*',
        // From live hits.
        'tfd', 'tag_exp',
        // Named but unlabelled — see the note in the Meta group.
        'gaf', 'rcb', '_tu', 'tcfd',
        // The same client-hint block Google Ads sends; off by default for the
        // same reason.
        'uaa', 'uab', 'uafvl', 'uamb', 'uam', 'uap', 'uapv', 'uaw'
      ], labels: {
        'en':      'GA4 event name',
        'tid':     'Measurement id (G-XXXXXXX)',
        'v':       'Measurement Protocol version (2 = GA4)',
        'cid':     'GA client id (from the _ga cookie)',
        'sid':     'GA session id',
        'sct':     'Session count for this visitor',
        'seg':     'Session engaged (1 = yes)',
        '_p':      'Page load id — same on every hit this view',
        '_s':      'Hit sequence number within this page load',
        'uid':     'User id',
        'dl':      'Page URL',
        'dr':      'Referrer URL',
        'dt':      'Page title',
        'ul':      'User language',
        'sr':      'Screen resolution',
        'cu':      'Currency',
        '_et':     'Engagement time since the previous hit (ms)',
        '_ee':     'Enhanced measurement produced this event',
        '_fv':     'First visit (1 = yes)',
        '_ss':     'Session start (1 = yes)',
        '_nsi':    'A new session id was issued',
        'gcs':     'Consent Mode signal — ad/analytics bits',
        'gcd':     'Consent Mode detail — per-purpose + defaults',
        'dma':     'EEA / DMA rules apply (1 = yes)',
        'dma_cps': 'DMA consent-per-service state',
        'npa':     'Non-personalised ads (1 = yes)',
        'gtm':     'Google tag container version',
        'ir':      'Ignore referrer',
        'tt':      'Traffic type override',
        '_dbg':    'GA4 debug mode — hit goes to DebugView',
        'pscdl':   'Privacy Sandbox cookie-deprecation label',
        'frm':     'Fired inside a frame',
        '_eu':     'Feature-usage bitmask',
        'ep.*':    'Event parameter (string)',
        'epn.*':   'Event parameter (number)',
        'up.*':    'User property (string)',
        'upn.*':   'User property (number)',
        'pr*':     'Item in the items array — pr1, pr2, … packed',
        'sst.*':   'Server-side tagging metadata',
        'tfd':     'Time from page load to this hit (ms)',
        'tag_exp': 'Google tag experiment ids for this hit',
        'uaa':     'Client hint · CPU architecture',
        'uab':     'Client hint · CPU bitness',
        'uafvl':   'Client hint · brand and full version list',
        'uamb':    'Client hint · mobile (1 = yes)',
        'uam':     'Client hint · device model',
        'uap':     'Client hint · platform',
        'uapv':    'Client hint · platform version',
        'uaw':     'Client hint · WoW64'
      }},
    { name: 'Universal Analytics (on the wire)', id: 'ua_wire', scope: { endpoint: ['ga/ua'] },
      keys: ['v', 'tid', 't', 'cid', 'uid', 'dl', 'dr', 'dt', 'ul', 'sr', 'ec',
             'ea', 'el', 'ev', 'ni', 'cu', 'z'], labels: {
        'v':   'Measurement Protocol version (1 = UA)',
        'tid': 'Property id (UA-XXXXXX)',
        't':   'Hit type — pageview, event, transaction …',
        'cid': 'GA client id',
        'uid': 'User id',
        'dl':  'Page URL',
        'dr':  'Referrer URL',
        'dt':  'Page title',
        'ul':  'User language',
        'sr':  'Screen resolution',
        'ec':  'Event category',
        'ea':  'Event action',
        'el':  'Event label',
        'ev':  'Event value',
        'ni':  'Non-interaction hit',
        'cu':  'Currency',
        'z':   'Cache buster'
      }}
  ];
  // Keys ending in '*' match by prefix — for values whose names carry a random
  // suffix (GA4 property ids, checkout tokens) and so cannot be listed literally.
  // Never captured: this script's own storage. 'ls.__tealium_cap' holds the
  // entire capture array, so recording it inside each row would nest the whole
  // history in every event and blow the localStorage quota within a few hits.
  var BLOCKLIST = ['ls.__tealium_cap', 'ls.__tealium_cap_fields', 'ls.__tealium_cap_custom',
                   'ls.__tealium_cap_ui', 'ls.__tealium_cap_sources',
                   'ls.__tealium_cap_migrated', 'ls.__tealium_cap_disc',
                   'ls.__tealium_cap_pills', 'ls.__tealium_cap_labels',
                   'ls.__tealium_cap_groups',
                   'ss.__tealium_cap'];
  // 10.0: the 28 keys a live huurwoningen SERP capture was still reporting as
  // Uncatalogued, plus the siblings that arrive on other hits of the same
  // features. Every one was visible before it had a name, so every one is
  // ticked — on a fresh install via DEFAULT_ON, on an existing one via the 10.0
  // migration. One list for both, so the two cannot drift.
  var TICKED_10_0 = [
    'serp.request_id', 'serp.ranking_version', 'serp.result.listing_ids',
    'serp.result.agent_ids', 'listing_count', 'serp.impression_trigger',
    'odp.serp_request_id', 'odp.serp_position', 'odp.serp_page_number',
    'ab_group',
    'tci.from_queue', 'tci.from_early_queue',
    'tci.early_queue_reason', 'tci.is_ready', 'tci.is_loading',
    'tealium.collect.dataEnrichment',
    'linkedin_event_id_*',
    'cp._scid', 'cp._scid_r', 'cp._ttp', 'cp._tt_enable_cookie', 'cp.ttcsid', 'cp.ttcsid_*',
    'meta_pixel.*', 'google_ads.*', 'ga4.measurementId', 'snap_pixel.*',
    'tiktok_pixel.*', 'linkedin_insight.*', 'bing_uet.tagId', 'awin.advertiserId',
    'promptwatch.projectId', 'openai.pixel_id', 'openai.event_name', 'openai.value',
    'openai.currency', 'trovit.account_id', 'trovit.country', 'rtbhouse.*',
    'serp_result.location', 'ad_target.univeArea', 'subscription.orderId'
  ];
  // 10.2: three more keys a live capture showed as Uncatalogued. Same rule as
  // 10.0: visible before they had a name, so ticked everywhere.
  var TICKED_10_2 = ['odp.postal_code', 'odp.listingIdShort', 'ad_slot'];
  // 10.5: the TikTok and Snap per-tag event ids, visible as uncatalogued.
  var TICKED_10_5 = ['tiktok_event_id_*', 'snap_event_id_*'];
  // 10.12: keys a live capture showed as Uncatalogued, ticked by the same rule.
  // Three are catalogued but deliberately NOT here: ls.tealium_va and its
  // per-profile copy (the whole visitor profile again, which the va.* group
  // already shows key by key, also off) and ls.seenListings (up to 500 ids).
  var TICKED_10_12 = ['odp.listing_type', 'odp.price_sale', 'ls.th_serp_clicks',
                      'ls.tealium_va_update', 'ss.maze*'];
  // 10.15: paid_click_source, set by the Collect strip extension on every web
  // profile since 03-12. Ticked so a reject-then-land test shows it at once.
  var TICKED_10_15 = ['paid_click_source'];
  // 10.16: the Pararius Office data layer and interaction extras (crm stack
  // #9508–#9520). New keys, ticked so an Office test session shows them at once.
  var TICKED_10_16 = ['page_route', 'content_language', 'field_name',
                      'is_internal', 'tracking_excluded', 'user_role',
                      'office_client_id', 'office_package', 'office_landlord_type',
                      'office_user_id', 'utm_source', 'utm_medium', 'utm_campaign',
                      'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid',
                      'li_fat_id', 'rdt_cid'];
  // 10.18: the actor.* keys and the th_actor cookie (front-end #23173). New keys,
  // ticked so the first capture after release shows who performed each event.
  var TICKED_10_18 = ['actor.type', 'actor.name', 'actor.source', 'cp.th_actor'];
  // Ticked on first run.
  var DEFAULT_ON = [
    'tealium_event', 'page_category', 'page_currency',
    'component_name', 'element_type', 'element_text',
    'interaction_id', 'interaction_type', 'destination_url',
    'odp.listing_id_short', 'odp.listing_id', 'odp.property', 'odp.title', 'odp.city',
    'odp.interior',
    'serp.result.search_query',
    'logged_in', 'customer_id_sha256',
    // The tenant profile, plus the site cookies and the two Google identifiers
    // beside them. Ticked because every one of these was VISIBLE before it was
    // catalogued — they arrived in the Uncatalogued block on each beacon — and
    // cataloguing an attribute should never be the thing that hides it.
    'monthly_income', 'employment_status', 'guarantor', 'age',
    'current_housing_situation', 'preferred_living_situation',
    'number_of_tenants', 'preferred_rent_start_date', 'preferred_contract_period',
    'cp.trace_id', 'cp.latest_search_locations', 'cp.__eoi', 'qp._gl',
    'meta.facebook-domain-verification', 'meta.og:image:type',
    // Same rule, second pass: the property-detail attributes and the ad-stack
    // ids were both arriving as uncatalogued. Note this leaves them ticked while
    // older siblings — odp.price_pcm, odp.rooms — are not. That is not a
    // judgement about which matters more, only about which was on screen
    // yesterday; the group's 'all' button settles it either way in one click.
    'odp.floor_space', 'odp.construction_type', 'odp.construction_year',
    'odp.upkeep', 'odp.energy_rating',
    'ls.rlv_userid_sharedId*', 'ls.panoramaId', 'ls.panoramaId_expiry',
    'reddit.event_name', 'reddit.pixel_id', 'cp._rdt_uuid', 'cp._rdt_cid', 'cp._rdt_em',
    'consent_decision', 'tci.consent_type',
    'google_ads_data_redaction', 'google_url_passthrough',
    'tealium.collect.endpoint', 'cp.__gcl_au',
    // Vendor click ids. Catalogued in an UNSCOPED group, so they have to be
    // ticked: cataloguing alone would have moved them out of Uncatalogued and
    // straight into invisibility on installs that map these cookies.
    'cp._fbc', 'cp._gcl_aw', 'cp._gcl_dc', 'cp._awin_awc', 'cp.awc',
    'cp._clck', 'cp._clsk',
    // 8.2: the rest of the _gcl_* family and its __ twins, plus the two custom
    // UDOs behind the Meta tags. All five were on screen as uncatalogued, so all
    // five are ticked — the same rule as every pass above it.
    'cp._gcl_gs', 'cp.__gcl_aw', 'cp.__gcl_gs',
    'meta.pageview_name', 'meta.external_ids',
    // 9.9: the UTMs. Were visible as uncatalogued on campaign landings.
    'qp.utm_source', 'qp.utm_medium', 'qp.utm_campaign', 'qp.utm_term',
    'qp.utm_content', 'qp.utm_id', 'qp.utm_source_platform',
    'qp.utm_creative_format', 'qp.utm_marketing_tactic'
  ].concat(TICKED_10_0, TICKED_10_2, TICKED_10_5, TICKED_10_12, TICKED_10_15, TICKED_10_16, TICKED_10_18, [
    // Everything below this point is derived, not listed — see wireDefaults().
    'event', 'reddit_pixel_event_id_*', 'fb_event_id_*',
    'tci.event_id'
  ]);
  // ───────────────────────────────────────────────────────────────────────────
  // The vendor wire groups are ticked BY SUBTRACTION: everything a group
  // catalogues is shown, except the families named here.
  //
  // The previous version listed the ticked keys one by one and it went wrong in
  // the obvious way. Each time a group gained parameters I ticked the handful I
  // was thinking about, and the rest stayed catalogued-but-invisible — GA4 ended
  // up hiding 30 of its 52 parameters, including first-visit, session-start,
  // engagement time and the client id. A debugger whose default is to hide most
  // of the payload is not doing its job, and no amount of care with a hand-kept
  // list would have held: the list and the catalogue drift the moment either
  // changes. Deriving it means a parameter added to a group is visible by
  // default, and staying hidden is the thing you have to ask for.
  //
  // What stays off is only ever high-volume machine noise: the browser
  // fingerprint Google sends on every hit, Google's experiment ids, Meta's ~38
  // feature flags, and GTM's opaque bitfields. Each is catalogued and labelled
  // and one click away in the Fields picker.
  // ───────────────────────────────────────────────────────────────────────────
  var WIRE_NOISE = {
    '*':        ['tag_exp', 'uaa', 'uab', 'uafvl', 'uam', 'uamb', 'uap', 'uapv', 'uaw'],
    'fb_wire':  ['expv2[*'],
    'gtm_wire': ['u', 'h', 'z'],
    'gam_wire': ['adxs', 'adys', 'biw', 'bih', 'scr_x', 'scr_y', 'u_his', 'u_h', 'u_w',
                 'u_ah', 'u_aw', 'u_cd', 'u_sd', 'abxe', 'btvi', 'ucis', 'adfs', 'sfv',
                 'ifi', 'dids', 'sc', 'cookie_enabled', 'ptt', 'gdfp_req', 'output', 'oid']
  };
  function wireDefaults() {
    var out = [];
    CATALOGUE.forEach(function (g) {
      if (!g.scope) return;
      var noise = (WIRE_NOISE['*'] || []).concat(WIRE_NOISE[g.id] || []);
      g.keys.forEach(function (k) { if (noise.indexOf(k) < 0) out.push(qid(g, k)); });
    });
    return out;
  }
  DEFAULT_ON = DEFAULT_ON.concat(wireDefaults());
  // Newly catalogued keys are ticked here so a fresh install still shows them.
  // An existing install already has its own tick list in localStorage and will
  // NOT pick these up: cataloguing a key removes it from the Uncatalogued block,
  // so without ticking it in the Fields picker (or running __capResetFields())
  // it would be captured silently and vanish from the console and the exports.
  // ───────────────────────────────────────────────────────────────────────────
  // BEACON ENDPOINTS — which requests count as "sent to the server".
  //
  // First match wins, so the bare-host catch-alls are last. The filename tests
  // deliberately carry no host, because a first-party collect domain
  // (collect.pararius.nl and the like) still serves the same /i.gif.
  //   collect — an outbound event: this is a hit EventStream will process.
  //   visitor — an AudienceStream lookup: it READS the visitor profile and the
  //             interesting part is the response, not the request.
  //   vendor  — a third-party pixel a Tealium tag fired. Still a client-to-server
  //             event, but it carries the VENDOR's parameter names, not the UDO,
  //             so it is never diffed against the utag payload.
  // ───────────────────────────────────────────────────────────────────────────
  var NET_ENDPOINTS = [
    { id: 'i.gif',           kind: 'collect', test: /\/(vdata\/)?i\.gif(\?|$)/i },
    // rp.gif is Reddit's ad pixel, not a Tealium endpoint — alb.reddit.com serves
    // it. Caught here because it is fired BY a Tealium tag and is exactly the kind
    // of hit worth watching, but it is a vendor pixel and typed as one.
    { id: 'rp.gif', kind: 'vendor', vendor: 'reddit', test: /\/rp\.gif(\?|$)/i },
    // The same Reddit pixel, current transport: a form-encoded POST to a bare
    // /rp with no extension. It was firing on every rentaroof capture and
    // landing in the discovery survey, because the rule above only ever matched
    // the .gif. Same id on purpose — one pill, one switch, one catalogue group —
    // and the body carries strictly more than the image URL did.
    { id: 'rp.gif', kind: 'vendor', vendor: 'reddit', eventKey: ['event'],
      host: /(^|\.)reddit\.com$/i, test: /\/rp(\?|$)/i },
    { id: 's.gif',           kind: 'collect', test: /\/s\.gif(\?|$)/i },
    { id: 'uidc.gif',        kind: 'collect', test: /\/uidc\.gif(\?|$)/i },
    { id: '/bulk-event',     kind: 'collect', test: /\/bulk-event(\?|$)/i },
    { id: '/event',          kind: 'collect', test: /tealiumiq\.com\/event(\?|$)/i },
    // Tealium's collect path on a FIRST-PARTY domain:
    //   datacollect.rentaroof.co.uk/treehouse/treehouse-cdp/2/i.gif
    // The path shape /<account>/<profile>/<n>/<endpoint> is what identifies these,
    // but the shape alone is not distinctive enough for /event and /bulk-event —
    // a site's own /v1/x/2/event would match it. So those two also require a
    // collect-style hostname. i.gif needs no such guard, the filename carries it.
    // Add your CNAME prefix here if a brand uses something other than these.
    { id: '/event',      kind: 'collect', host: /^(data)?collect\.|^tms\.|^tags\./i,
      test: /\/[^\/]+\/[^\/]+\/\d+\/event(\?|$)/i },
    { id: '/bulk-event', kind: 'collect', host: /^(data)?collect\.|^tms\.|^tags\./i,
      test: /\/[^\/]+\/[^\/]+\/\d+\/bulk-event(\?|$)/i },
    { id: 'dle',             kind: 'visitor', test: /\/dle(\?|\/|$)/i },
    { id: 'datacloud',       kind: 'visitor', test: /datacloud\.tealiumiq\.com\//i },
    { id: 'visitor-service', kind: 'visitor', test: /visitor-service\.tealiumiq\.com\//i },
    { id: 'collect',         kind: 'collect', test: /collect\.tealiumiq\.com\//i },
    // ─── VENDOR PIXELS ───────────────────────────────────────────────────────
    // Third-party endpoints a Tealium tag fires. None of them is a Tealium
    // endpoint and none carries the UDO, so they are typed 'vendor': shown as
    // pixel rows and never diffed against the utag payload.
    //
    // Each entry names the parameter that carries the vendor's own event name
    // ('eventKey'), because none of them agrees on it — Meta says ev, UET says
    // evt, GA4 says en. That value becomes the row headline in the console.
    //
    // Every test is either host-guarded or matches a path specific enough that
    // it cannot be confused with a site's own routes. The library files
    // (connect.facebook.net, bat.js, clarity.ms/tag/…, dwin1.com) are requests
    // but not events, and match nothing here on purpose.
    // Meta pixel. rqm=POST hits carry the same parameters in the body.
    { id: 'fb/tr', kind: 'vendor', vendor: 'Meta', eventKey: ['ev'],
      host: /(^|\.)facebook\.com$/i, test: /\/tr\/?(\?|$)/i },
    // Awin conversion tag. tv=2 is the image tag; the .php spellings are the
    // older form and are still in the wild.
    { id: 'awin', kind: 'vendor', vendor: 'Awin', eventKey: ['tt'],
      host: /(^|\.)awin1\.com$/i, test: /\/s?read\.(img|php)(\?|$)/i },
    // Microsoft Advertising UET. /actionp/ is the variant some tag versions use.
    { id: 'uet', kind: 'vendor', vendor: 'Microsoft Advertising (UET)', eventKey: ['evt', 'ea'],
      host: /(^|\.)bat\.bing\.(com|net)$/i, test: /\/actionp?\/\d+(\?|$)/i },
    // Microsoft Clarity. A POST with a JSON body, not a pixel — see the
    // catalogue group for why its fields cannot be broken out individually.
    { id: 'clarity', kind: 'vendor', vendor: 'Microsoft Clarity',
      host: /(^|\.)clarity\.ms$/i, test: /\/(collect|c\.gif)(\?|$)/i },
    // Google Ads conversions and remarketing. The conversion label lives in the
    // path for /conversion/AW-xxx/ hits and in the 'label' parameter otherwise;
    // the newer endpoints name the event in 'en' instead, so both are read.
    { id: 'gads', kind: 'vendor', vendor: 'Google Ads', eventKey: ['label', 'en'],
      test: /\/pagead\/(1p-)?(viewthrough)?(conversion|user-list)\//i },
    { id: 'gads', kind: 'vendor', vendor: 'Google Ads',
      test: /\/ads\/ga-audiences(\?|$)/i },
    // The Google tag's current conversion path, which replaced /pagead/ for
    // accounts on the newer tag. Same account, same conversions, different URL —
    // it turns up on google.com, on pagead2.googlesyndication.com and on
    // ad.doubleclick.net (/ccm/s/collect), so this is matched on path alone.
    { id: 'gads', kind: 'vendor', vendor: 'Google Ads', eventKey: ['label', 'en'],
      test: /\/ccm\/(s\/)?collect(\?|$)/i },
    // Remarketing, likewise moved off /pagead/viewthroughconversion. The AW id
    // is the path segment: /rmkt/collect/11229689579/
    { id: 'gads', kind: 'vendor', vendor: 'Google Ads', eventKey: ['label', 'en'],
      test: /\/rmkt\/collect\//i },
    // Enhanced conversions for leads. The SAME upload is served on two paths —
    // /ccm/form-data/<AW id> and /pagead/form-data/<AW id> — with a byte-for-byte
    // identical parameter set across 113 captured hits, so one rule takes both.
    // Worth separating in your head from the other Google Ads legs even though
    // it shares their id: this is the only one that uploads a hashed email.
    { id: 'gads', kind: 'vendor', vendor: 'Google Ads (enhanced conversions)',
      eventKey: ['label', 'en'], test: /\/(ccm|pagead)\/form-data\//i },
    // GTM reporting on ITSELF — which container loaded, which tags fired. Not a
    // marketing hit and nothing is measured by it, but it is proof that a Google
    // tag container is running on the page and it names the ids that container
    // manages. On a Tealium site that is worth seeing rather than filtering out.
    { id: 'gtm', kind: 'vendor', vendor: 'Google Tag Manager (diagnostics)', eventKey: ['e'],
      host: /(^|\.)googletagmanager\.com$/i, test: /\/a(\?|$)/i },
    // /td is the same conversation on a different path — the newer Google tag
    // reports itself here, with the container in 'id' and the tag ids in 'tdp'.
    // It shares the 'gtm' id deliberately: one pill, one switch, one catalogue
    // group, exactly as the five Google Ads entries above share theirs. The path
    // that matched is on the row's request line when you need to tell them apart.
    { id: 'gtm', kind: 'vendor', vendor: 'Google Tag Manager (diagnostics)', eventKey: ['e'],
      host: /(^|\.)googletagmanager\.com$/i, test: /\/td(\?|$)/i },
    // PromptWatch, found by the discovery survey on rentaroof: a POST of JSON,
    // loaded by its own client.min.js which GTM injects. The parameter names are
    // the flattened body, so 'payload.href' is the literal captured key.
    { id: 'promptwatch', kind: 'vendor', vendor: 'PromptWatch', eventKey: ['action'],
      host: /(^|\.)promptwatch\.com$/i, test: /\/event(\?|$)/i },
    // Google Ad Manager ad requests, from GPT (pubads_impl.js) on the
    // Huurwoningen SERP and ODP. Found by the discovery survey. Not a Tealium tag
    // and not a conversion: it is the page asking Google for the ads to show,
    // carrying the ad-unit paths, slot sizes and the TCF string. The impression
    // and viewability side lives in the ad_unit beacons, not here.
    { id: 'gam', kind: 'vendor', vendor: 'Google Ad Manager (ad request)',
      eventName: '(ad request)',
      host: /(^|\.)doubleclick\.net$/i, test: /\/gampad\/ads(\?|$)/i },
    // Dignify chat widget config: one POST per page load, sending the page URL,
    // title and referrer to fetch the widget's settings. Found by the discovery
    // survey, loaded by api.dignify.chat/loader.js rather than by a Tealium tag.
    { id: 'dignify', kind: 'vendor', vendor: 'Dignify chat (widget config)',
      eventName: '(widget config)',
      host: /(^|\.)dignify\.chat$/i, test: /\/widget\/config(\?|$)/i },
    // Addrevenue affiliate pixel — the whole surface its two scripts call:
    // track.js posts the conversion to /t and a keep-alive to /ajax/heartbeat,
    // and before either can happen five further endpoints resolve the
    // advertiser, the channel and the partner tag set. Every entry shares the
    // 'addrevenue' id (and so one pill, one catalogue group) the same way GTM's
    // /a and /td entries share theirs — the vendor text tells them apart on the
    // row itself.
    //
    // The lookups, listed BEFORE /t on purpose. endpointFor() takes the first
    // rule that matches and tests the WHOLE url, and /fetch/advertiser/id?url=
    // is built with encodeURI, which leaves the page URL's slashes and query
    // raw inside the parameter — a page path ending in /t would otherwise be
    // read as a conversion. Specific paths first, generic /t last.
    //
    // None of these sends a conversion, but each one is a request
    // to an affiliate network with the page URL on it, and each is a step the
    // conversion depends on: if /fetch/advertiser/id answers -1 or the channel
    // lookups come back empty, sendEvent() returns before it ever posts to /t.
    // Logging them is how a missing conversion stops being a mystery. They were
    // already leaving the browser — the discovery survey was reporting
    // /fetch/advertisers/tags as an unknown third-party endpoint — so this is
    // naming what was visible, not capturing anything new.
    //
    // /fetch/advertisers/tags is mastertag.js asking which partner tags to load
    // for this page (Intently, Addmax Offers). It is cached in sessionStorage
    // under 'addrevenue_tags', so it fires once per session per tab, not once
    // per pageview.
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue (partner tags)', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/fetch\/advertisers\/tags(\?|$)/i },
    // track.js resolving the advertiser from the page URL, whenever the tag did
    // not pass an advertiserId itself. The response is the bare id, or -1 for
    // 'this URL belongs to no advertiser' — which silently ends the conversion.
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue (advertiser lookup)', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/fetch\/advertiser\/id(\?|$)/i },
    // The two channel lookups: without a clickId, one of these has to return a
    // channel or no conversion is sent at all.
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue (channel by discount code)', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/ajax\/getChannelByDiscountCodes(\?|$)/i },
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue (channel by cross-device id)', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/ajax\/getChannelByCrossDeviceId(\?|$)/i },
    // Shopify-only, and we are not a Shopify site — catalogued so that if it
    // ever does appear it arrives named rather than as a discovery row.
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue (Shopify discount code)', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/ajax\/getDiscountCodeFromShopifyEvent(\?|$)/i },
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/t(\?|$)/i },
    { id: 'addrevenue', kind: 'vendor', vendor: 'Addrevenue (heartbeat)', eventKey: ['type'],
      host: /(^|\.)addrevenue\.io$/i, test: /\/ajax\/heartbeat(\?|$)/i },
    // Meta's Conversions API Gateway. The hostname is a per-deployment hash on
    // AWS and differs by brand and by region — dv-<32 hex>.ecs.us-east-1.on.aws
    // on huurwoningen, tw-<32 hex>.ecs.us-west-2.on.aws on rentaroof — so there
    // is no fixed host to match. The .on.aws suffix plus a /events path plus the
    // gateway's own 'cee' query parameter is what identifies it; requiring all
    // three is what stops this claiming an unrelated Lambda on the same suffix.
    { id: 'fb_capi', kind: 'vendor', vendor: 'Meta CAPI Gateway', eventKey: ['event_name'],
      host: /\.on\.aws$/i, test: /\/events\?(?:[^#]*&)?cee=/i },
    // The same gateway's configured fallbackDomain, which on both brands is a
    // Google Cloud Run host rather than an AWS one. Never seen firing — the AWS
    // endpoint has not failed in any capture — but a retry would otherwise land
    // in the discovery survey instead of on a Meta row, which is precisely when
    // you would least want to go looking for it.
    { id: 'fb_capi', kind: 'vendor', vendor: 'Meta CAPI Gateway (fallback)',
      eventKey: ['event_name'],
      host: /\.run\.app$/i, test: /\/events\?(?:[^#]*&)?cee=/i },
    // OpenAI's advertising pixel. The events endpoint batches, so one row here
    // is one request holding 'ec' events, split into a row each by the capture.
    { id: 'openai', kind: 'vendor', vendor: 'OpenAI pixel', eventKey: ['type'],
      host: /(^|\.)openai\.com$/i, test: /\/v1\/sdk\/events(\?|$)/i },
    // The per-pixel config the SDK fetches before it sends anything. It decides
    // whether automatic advanced matching is on, so it is worth a row of its own
    // even though it measures nothing: it is the switch, not the hit.
    { id: 'openai', kind: 'vendor', vendor: 'OpenAI pixel (config)',
      eventName: '(pixel config)',
      host: /(^|\.)openai\.com$/i, test: /\/pixel-config\/v1\//i },
    // Snapchat's pixel. tr.snapchat.com carries the events; tr6 is the same
    // endpoint on an IPv6-only host, sent an empty item purely to learn the
    // visitor's IPv6 address; tr-shadow is the SDK's own A/B copy. One POST holds
    // a batch, split into a row per item by eventsFromJSON. Items that are not
    // events have no 'ev', so eventName names what kind of item they are.
    { id: 'snap', kind: 'vendor', vendor: 'Snapchat pixel', eventKey: ['ev', 'log.name'],
      eventName: snapItemName,
      host: /^tr(6|-shadow)?\.snapchat\.com$/i, test: /\/p(\?|$)/i },
    // The cookie-match legs: /cm/s and /cm/i are iframes that sync the _scid
    // cookie with Snap's own domain, /cm/si sends the native-app click id. The
    // iframes are only seen by the PerformanceObserver, so they arrive bodyless.
    { id: 'snap', kind: 'vendor', vendor: 'Snapchat pixel (cookie match)',
      eventName: '(cookie match)',
      host: /^tr(6|-shadow)?\.snapchat\.com$/i, test: /\/cm\/(s|i|si)(\?|$)/i },
    // TikTok's pixel. Specific paths before the bare /pixel, since endpointFor
    // takes the first rule that matches.
    { id: 'tiktok', kind: 'vendor', vendor: 'TikTok pixel (auto-collected)',
      eventKey: ['action', 'auto_collected_properties.page_trigger'],
      host: /(^|\.)tiktok\.com$/i, test: /\/api\/v2\/pixel\/act(\?|$)/i },
    // These two always carry action 'Pf', which is not an event: it is the
    // SDK's internal name for its own page reports. What tells them apart is
    // action_event, so that is the headline — see tiktokPageReport.
    { id: 'tiktok', kind: 'vendor', vendor: 'TikTok pixel (engagement)',
      eventKey: [], eventName: tiktokPageReport,
      host: /(^|\.)tiktok\.com$/i, test: /\/api\/v2\/pixel\/inter(\?|$)/i },
    { id: 'tiktok', kind: 'vendor', vendor: 'TikTok pixel (performance)',
      eventKey: [], eventName: tiktokPageReport,
      host: /(^|\.)tiktok\.com$/i, test: /\/api\/v2\/pixel\/perf(\?|$)/i },
    { id: 'tiktok', kind: 'vendor', vendor: 'TikTok pixel', eventKey: ['event'],
      host: /(^|\.)tiktok\.com$/i, test: /\/api\/v2\/pixel(\?|$)/i },
    // The SDK's older measurement paths, still in its endpoint table.
    { id: 'tiktok', kind: 'vendor', vendor: 'TikTok pixel (measurement)',
      eventKey: ['event', 'action'],
      host: /(^|\.)tiktok\.com$/i,
      test: /\/api\/v2\/(performance|interaction|performance_interaction)(\?|$)/i },
    // A copy of the first tracked event on the page, re-sent to an IPv6-only host
    // so TikTok learns the IPv6 address too. Named EnrichIpv6, with the event it
    // copied in trigger_event.
    { id: 'tiktok', kind: 'vendor', vendor: 'TikTok pixel (IPv6 enrich)', eventKey: ['event'],
      host: /(^|\.)tiktokw\.us$/i, test: /\/ipv6\/enrich_ipv6(\?|$)/i },
    // LinkedIn Insight Tag. /collect is the pixel and a plain page load sends it
    // with no conversionId, hence the fallback name.
    { id: 'linkedin', kind: 'vendor', vendor: 'LinkedIn Insight', eventKey: ['conversionId'],
      eventName: '(page view)',
      host: /(^|\.)linkedin\.com$/i, test: /\/collect\/?(\?|$)/i },
    // Website actions. The body is base64, usually of gzip — 'decode' turns it
    // back into JSON before anything reads it. A DWELL report is a PAGE_VISIT
    // with a subtype, so the subtype is read first.
    { id: 'linkedin', kind: 'vendor', vendor: 'LinkedIn Insight (website actions)',
      eventKey: ['signalSubType', 'signalType'], decode: liDecode,
      host: /(^|\.)linkedin\.com$/i, test: /\/wa\/?(\?|$)/i },
    { id: 'linkedin', kind: 'vendor', vendor: 'LinkedIn Insight (tag error)',
      eventName: '(tag error)',
      host: /(^|\.)linkedin\.com$/i, test: /\/insight_tag_errors\.gif(\?|$)/i },
    // Thribee's conversion pixel — a bare new Image() to rd.clk.thribee.com,
    // which the HTMLImageElement.src hook below catches.
    //
    // NOT YET SEEN ON A REAL HIT, and that is the finding rather than a caveat.
    // The rentaroof tag loads the library and calls ta('init', …) inside
    //   if (!pathname.includes('/react/checkout/')) { … }
    // then calls ta('send','lead') inside a nested
    //   if (pathname.includes('/react/checkout/')) { … }
    // The two conditions are each other's negation, so the send is unreachable
    // and no lead has ever been sent. Catalogued anyway: the day that tag is
    // fixed, the hit shows up named instead of as a discovery row.
    { id: 'thribee', kind: 'vendor', vendor: 'Thribee (Trovit)', eventKey: ['_t', 'lbl'],
      host: /(^|\.)thribee\.com$/i, test: /\/index\.php(\?|$)/i },
    // GA4. /g/collect is distinctive enough to need no host guard, which is what
    // catches a server-side container on a first-party domain.
    { id: 'ga4', kind: 'vendor', vendor: 'Google Analytics 4', eventKey: ['en'],
      test: /\/g\/(s\/)?collect(\?|$)/i },
    { id: 'ga4', kind: 'vendor', vendor: 'Google Analytics 4', eventKey: ['en'],
      test: /\/mp\/collect(\?|$)/i },
    // Universal Analytics, host-guarded because a bare /collect is far too
    // generic. Only fires if something is still sending v=1 hits. 'collect' is
    // anchored as the first or second path segment so this cannot also claim the
    // GA4 /g/collect above it.
    { id: 'ga/ua', kind: 'vendor', vendor: 'Universal Analytics', eventKey: ['t'],
      host: /(^|\.)google-analytics\.com$|(^|\.)analytics\.google\.com$/i,
      test: /\/\/[^\/]+\/([jr]\/)?collect(\?|$)/i }
  ];
  // Library and profile assets are requests, but not events — never log them.
  var NET_IGNORE = /(^|\.)tiqcdn\.com$/i;
  // ───────────────────────────────────────────────────────────────────────────
  // CONSOLE PILLS — one look tells you who the hit went to.
  //
  // Keyed by endpoint id, so the two-entry vendors (gads, ga4) share one style.
  // 'tag' replaces the generic PIXEL badge: a row that says META reads faster
  // than one that says PIXEL and makes you go and find the endpoint name.
  //
  // The colours approximate each vendor's primary brand colour, adjusted where
  // two of them would otherwise be indistinguishable at pill size — Meta and
  // Google Ads are both blue, so Meta keeps the deeper one. Clarity and Awin are
  // the two I am least sure of and are picked mainly to stay distinct from the
  // rest; if you know the real brand values, this map is the only place to change
  // them and nothing else needs touching. Text colour is not stored: it is
  // computed from the background so any colour you drop in stays readable.
  // ───────────────────────────────────────────────────────────────────────────
  var VENDOR_PILL = {
    'fb/tr':   { tag: 'META',    colour: '#0866ff' },  // Meta blue
    'rp.gif':  { tag: 'REDDIT',  colour: '#ff4500' },  // Reddit orange-red
    'ga4':     { tag: 'GA4',     colour: '#f9ab00' },  // Google Analytics amber
    'ga/ua':   { tag: 'UA',      colour: '#a65200' },  // darker: legacy
    'gads':    { tag: 'GADS',    colour: '#4285f4' },  // Google blue
    'uet':     { tag: 'UET',     colour: '#008373' },  // Bing teal
    'clarity': { tag: 'CLARITY', colour: '#9c27b0' },  // approximate
    'awin':    { tag: 'AWIN',    colour: '#d81b60' },  // approximate
    // Brown, and not a brand value — I do not know PromptWatch's. Picked because
    // it is the one family nothing else here occupies, which is the only job a
    // pill colour has to do.
    'promptwatch': { tag: 'PWATCH', colour: '#795548' },
    // Approximate — not a verified brand colour, picked only to stay distinct
    // from everything else in this table.
    'addrevenue': { tag: 'ADDREV', colour: '#558b2f' },
    // Meta blue, darkened. Same family as META because it is the same pixel's
    // other half, distinct enough that a server-side leg never reads as a
    // browser one while you scroll.
    'fb_capi': { tag: 'META S2S', colour: '#0a3d91' },
    // OpenAI's brand green. Close to UET's teal, which is a real cost — they are
    // told apart by the tag text rather than at a glance. Kept anyway, because a
    // made-up colour for a vendor that HAS one is the worse trade.
    'openai': { tag: 'OPENAI', colour: '#10a37f' },
    // Snapchat's yellow. Nothing else here is yellow, and the text colour is
    // computed, so it stays readable.
    'snap':    { tag: 'SNAP',    colour: '#fffc00' },
    // TikTok's red-pink. Near Reddit's orange-red and Awin's pink; told apart by
    // the tag text. TikTok's other brand colours are black, which disappears on
    // a dark console, and a cyan that is already the Tealium collect pill.
    'tiktok':  { tag: 'TIKTOK',  colour: '#fe2c55' },
    // LinkedIn blue. Close to Meta's and Google's, the same trade as OpenAI.
    'linkedin': { tag: 'LINKEDIN', colour: '#0a66c2' },
    // Google green, the one Google colour nothing else here uses. An ad request
    // is not a measurement hit, so it should not borrow GADS blue.
    'gam':     { tag: 'GAM',     colour: '#34a853' },
    // Approximate, not a verified brand colour — picked to stay distinct.
    'dignify': { tag: 'DIGNIFY', colour: '#00897b' },
    // Lifull Connect's magenta, approximate. Distinct from Awin's pink by being
    // lighter and from Meta's blue by being nowhere near it.
    'thribee': { tag: 'THRIBEE', colour: '#c2185b' },
    // Grey on purpose: GTM's ping measures nothing, it only proves GTM is here.
    // A brand colour would give it the same visual weight as a real marketing
    // hit, which is the wrong signal.
    'gtm':     { tag: 'GTM',     colour: '#5f6368' }
  };
  // What the on-screen pill calls itself.
  var PILL_NAME = 'TAGS';
  var PILL_VENDOR_FALLBACK = '#ec407a';  // a vendor endpoint with no entry above
  var PILL_BEACON  = '#26c6da';          // Tealium collect
  var PILL_VISITOR = '#4527a0';          // Tealium visitor service
  // utag calls are the site's own intent and the reference every beacon is
  // compared against, so they get a colour family no vendor uses (green) AND a
  // ring, which is what makes them findable while scrolling past a wall of
  // vendor pills.
  var PILL_VIEW      = '#1b7f3b';
  var PILL_LINK      = '#5f9e26';
  var PILL_RECOVERED = '#616161';
  // ───────────────────────────────────────────────────────────────────────────
  // DISCOVERY — the vendors that are NOT in the list above.
  //
  // Everything up to here can only find hits somebody already knew to look for.
  // The interesting failure of a tag audit is the opposite one: a pixel nobody
  // remembers adding, or one a vendor's own library loads behind your back. So
  // every request that does NOT match a known endpoint gets a second look.
  //
  // Two rules keep this from ruining the tool.
  //
  // FIRST: discovery is a SURVEY, not a capture. A property page makes a few
  // hundred requests; recorded as normal rows they would blow past MAX_ROWS and
  // MAX_BYTES within two page views and evict the real captures — the feature
  // would destroy the thing it is meant to support. So discoveries go to their
  // own store, with their own budget, deduplicated by host + path SHAPE rather
  // than per hit: one line per endpoint, with a count. Read it, and when
  // something turns out to matter, promote it to a NET_ENDPOINTS entry above and
  // it gets the full treatment.
  //
  // SECOND: attribution beats pattern-matching. Guessing "does this look like
  // tracking" from the URL alone can only ever recognise shapes I thought of,
  // which is precisely the problem being solved. The stack knows better: the
  // script that made the request is on it. So DISC_TEALIUM identifies utag's own
  // code, every script utag loads is remembered (transitively — a library loaded
  // BY a Tealium-loaded library still counts), and each request is labelled with
  // who actually fired it. A pixel Tealium did not fire is still worth seeing,
  // and knowing that it wasn't Tealium is itself the finding.
  // ───────────────────────────────────────────────────────────────────────────
  // ───────────────────────────────────────────────────────────────────────────
  // CONTAINERS — which tag manager fired this.
  //
  // A site running two tag managers is the normal case, not the exception, and
  // it is where the expensive mistakes live: the same conversion counted twice
  // because Tealium and a Google tag both send it, or two containers reporting
  // different consent for the same user. Neither shows up as an error anywhere.
  //
  // Identified by the URL of the script on the stack. Every script a container
  // loads inherits its owner, transitively, so a vendor library loaded by GTM is
  // still attributed to GTM three hops later.
  //
  // `short` and `colour` are what the inline fired-by label on the collapsed
  // console line uses. Tealium takes the collect cyan it already owns in the
  // legend and GTM stays in its grey family, so a hit fired by a container reads
  // in the SAME colour wherever that container appears — which is the whole
  // point of showing it inline: a META pixel labelled in GTM grey is visible
  // while scrolling, without expanding anything.
  //
  // These are TEXT colours, so they run a shade lighter than the filled pills
  // would: #5f6368 is fine inside a coloured box and mud as bare glyphs on a
  // dark console.
  // ───────────────────────────────────────────────────────────────────────────
  var CONTAINERS = [
    { id: 'tealium', name: 'Tealium', short: 'Tealium', colour: '#26c6da',
      test: /(^|\.)tiqcdn\.com\/|\/utag(\.js|\.sync\.js|\/)/i },
    // gtm.js (and GTM's /a diagnostics ping) is the GTM container. gtag.js and
    // gtag/destination are deliberately NOT here: they are a LIBRARY, and one
    // instance serves every caller on the page — Tealium's Google Ads tag pushes
    // into the same gtag.js that GTM or the page may have loaded. Matching its
    // URL here attributed every Google Ads hit on huurwoningen.com to GTM after
    // GTM's Google Ads tags had been paused (2026-09-16). gtag.js now inherits
    // its owner through scriptOwner (whoever inserted the <script>), and hits
    // it sends are attributed by the gtag COMMAND that caused them — see
    // GTAG COMMANDS below.
    { id: 'gtm', name: 'Google Tag Manager', short: 'GTM', colour: '#9aa0a6',
      test: /(^|\.)googletagmanager\.com\/(gtm\.js|a(\?|$))/i },
    { id: 'adobe', name: 'Adobe Launch / DTM', short: 'Adobe', colour: '#fa0f00',
      test: /(^|\.)assets\.adobedtm\.com\/|\/(launch|satelliteLib)-[A-Za-z0-9]+(\.min)?\.js/i },
    { id: 'commandersact', name: 'Commanders Act', short: 'CmdrsAct', colour: '#9575cd',
      test: /(^|\.)tagcommander\.com\/|\/tc_[A-Za-z0-9_]+\.js/i },
    { id: 'segment', name: 'Segment', short: 'Segment', colour: '#52bd94',
      test: /(^|\.)cdn\.segment\.(com|io)\/analytics/i }
  ];
  function containerById(id) {
    for (var i = 0; i < CONTAINERS.length; i++) if (CONTAINERS[i].id === id) return CONTAINERS[i];
    return null;
  }
  function containerOfUrl(u) {
    for (var i = 0; i < CONTAINERS.length; i++) if (CONTAINERS[i].test.test(u)) return CONTAINERS[i].id;
    return '';
  }
  // Kept as its own name because discovery's wording ('tealium:direct') and the
  // tests that pin it both read as Tealium-specific. It is just the Tealium
  // entry of CONTAINERS.
  var DISC_TEALIUM = CONTAINERS[0].test;
  // ───────────────────────────────────────────────────────────────────────────
  // Some vendors say who fired them, in the payload. That is independent of the
  // stack, so when the two agree the attribution is beyond doubt — and when they
  // DISAGREE that is worth surfacing rather than silently preferring one.
  //
  // Only parameters whose value names a tag manager are used. Google's 'gtm='
  // is deliberately absent: it is the gtag library version and is present
  // whenever gtag.js is loaded, including when Tealium is the thing that loaded
  // it, so it proves nothing about which container fired the hit. Nor does
  // 'scrsrc': it is the host gtag.js was served from, googletagmanager.com no
  // matter who inserted the script, so it used to "confirm" GTM on hits that
  // Tealium fired. Google hits are attributed by their gtag command instead.
  // ───────────────────────────────────────────────────────────────────────────
  var CONTAINER_DECLARED = [
    // Meta writes its integration agent here: tmtealium, plgtagmanager, …
    { param: 'a',       tealium: /tealium/i,      gtm: /gtagmanager|googletagmanager|^gtm/i },
    // Reddit names the reporting partner.
    { param: 'partner', tealium: /^tealium$/i,    gtm: /^google/i },
    // UET's tag-source marker, e.g. gtm002.
    { param: 'tm',      tealium: /tealium/i,      gtm: /^gtm/i },
    // Google's developer id. Tealium's Google Ads template runs
    // gtag('set', {'developer_id.dYmQxMT': true}) and every hit gtag.js then
    // sends for the AW- destination carries did=dYmQxMT (gdid= on the newer
    // endpoints). GTM sets no developer id. A stable, version-independent
    // wire-level tell — but ONLY on Google Ads hits: 'set' is global to the
    // shared gtag instance, so once Tealium has run it, GTM's GA4 hits sent
    // afterwards carry gdid=dYmQxMT too (seen 2026-09-16: GA4 page_view without
    // it, user_engagement a second later with it). Hence the 'only' guard.
    { param: 'did',     tealium: /^dYmQxMT$/, only: ['gads'] },
    { param: 'gdid',    tealium: /^dYmQxMT$/, only: ['gads'] }
  ];
  // Never a tracking hit whatever the query string says: a library with a
  // cache-busting ?v= is still a library.
  var DISC_ASSET = /\.(js|mjs|cjs|css|less|scss|woff2?|ttf|otf|eot|map|wasm|mp4|webm|ogv|ogg|mp3|wav|flac|pdf|zip|gz|ico|svg|txt|xml|webmanifest)(\?|#|$)/i;
  // Endpoints the discovery survey should stop reporting. These are NOT
  // catalogued vendors and never become rows — they are noise that has been
  // looked at once and ruled out, and the registry is more useful without them.
  //
  // Host alone is not enough for either: pagead2.googlesyndication.com also
  // serves the Google Ads conversion pixel, which must keep matching. So each
  // rule is host AND path, and the pair is applied only in the discovery survey
  // — never in endpointFor, where it could hide a real hit.
  //
  //   accounts.google.com/gsi/*   Sign in with Google. client_id and the as/bs
  //                               pair are anti-forgery session tokens for the
  //                               One Tap prompt, not measurement.
  //   /pagead/ping                Ad-serving diagnostics from the publisher ad
  //                               stack. Opaque nested-array body, no ids.
  //   adtrafficquality /getconfig/sodar
  //                               GPT's invalid-traffic (anti-fraud) config
  //                               fetch. Flagged only because 'tid' looks like an
  //                               id; here it is the literal 'gpt'.
  var DISC_IGNORE = [
    { host: /(^|\.)google\.com$/i,             path: /^\/gsi\//i },
    { host: /(^|\.)googlesyndication\.com$/i,  path: /^\/pagead\/ping(\/|$)/i },
    { host: /(^|\.)adtrafficquality\.google$/i, path: /^\/getconfig\/sodar(\/|$)/i }
  ];
  function discIgnored(host, path) {
    for (var i = 0; i < DISC_IGNORE.length; i++) {
      var r = DISC_IGNORE[i];
      if (r.host.test(host) && r.path.test(path)) return true;
    }
    return false;
  }
  // Content images. A .gif with a query string is treated as pixel-shaped
  // because nothing serves resized content GIFs any more; the others need a
  // reason beyond their extension, which is what keeps image CDNs out of the
  // registry (/photo.jpg?w=400 is a resize, not a beacon).
  var DISC_IMAGE = /\.(png|jpe?g|webp|avif|bmp)(\?|#|$)/i;
  var DISC_GIF   = /\.gif(\?|#|$)/i;
  // Path words that mean 'this endpoint exists to be told things'. Deliberately
  // conservative: 'tag' and 'api' are omitted because they match half the web.
  var DISC_PATH_HINT = new RegExp('(^|[\\/._-])(' + [
    'pixel', 'pxl', 'track(ing)?', 'collect', 'beacon', 'events?', 'analytics',
    'telemetry', 'impressions?', 'conv(ersion)?', 'measure', 'idsync',
    'usersync', 'cksync', 'match(ing)?', 'hit', 'rum', 'metrics', 'activity',
    'audience', 'retarget(ing)?', 'tr', 'v\\d/t'
  ].join('|') + ')([\\/._-]|\\d|$)', 'i');
  // Parameter NAMES that carry an identity. One of these on a third-party
  // request is a strong tell even when the path says nothing.
  var DISC_ID_PARAM = /^(uid|cid|sid|vid|did|pid|tid|uuid|guid|aid|user_?id|client_?id|session_?id|visitor_?id|device_?id|_ga|_fbp|fbp|idfa|aaid|adid|gclid|msclkid|dclid|ttclid|li_fat_id|external_id)$/i;
  // Parameter NAMES that habitually carry the page or referrer URL. Handing the
  // server the address of the page you are on has exactly one purpose.
  var DISC_URL_PARAM = /^(dl|dr|du|url|u|page|page_?url|loc|location|href|ref|referr?er|r|d|src_?url|document_?location)$/i;
  var DISC_KEY       = '__tealium_cap_disc';
  var DISC_MAX       = 300;      // endpoints remembered, least-recently-seen evicted
  var DISC_MAX_PARAMS = 40;      // parameter names kept per endpoint
  var DISC_FLUSH_MS  = 400;      // registry writes are debounced, see discFlush()
  // Second-level public suffixes, so rentaroof.co.uk is one site and not two.
  var DISC_TWO_LEVEL = /\.(co|com|org|net|ac|gov|edu|sch|ltd|plc|me|in|or|ne)\.[a-z]{2,3}$/i;
  // Attributes that are SUPPOSED to differ between the utag payload and the
  // beacon, so comparing them would only produce noise: the timestamp and random
  // are stamped per hit, and 'ut.event' reports the last view rather than this
  // hit's type (see the closing note in this file).
  var NET_DIFF_IGNORE = /^tealium_(timestamp|random)|^tealium_session_event_number$|^ut\.event$/;
  var NET_LINK_WINDOW_MS = 1500;  // fallback only, same idea as CLICK_WINDOW_MS
  var NET_DEDUPE_MS = 3000;       // one request seen by two hooks is still one request
  var MAX_VALUE_LEN = 90;   // console display only; exports carry full values
  var MAX_ROWS = 500;
  var MAX_BYTES = 3000000;  // whole-store ceiling, see save()
  var RAW_MAX_FIELDS = 25;  // payloads at or under this size keep every raw key/value
  // A beacon carries the whole UDO as query parameters — routinely 100+ of them,
  // most uncatalogued and all of them interesting, since the point of watching
  // the wire is to see what actually went over it. So beacons keep raw values
  // well past RAW_MAX_FIELDS, with each value clipped to stay inside the quota.
  var NET_RAW_MAX_FIELDS = 150;
  var NET_RAW_MAX_LEN = 200;
  // Browser-storage blobs that are catalogued for their presence and shape, not
  // their bulk. A catalogued key is stored on every row whether or not it is
  // ticked, and utag rows are otherwise never clipped, so the visitor-profile
  // cache (several KB of JSON) and a 500-entry seenListings would each eat the
  // MAX_BYTES store and push real captures out. These are stored clipped —
  // exports included — which is the one exception to "exports carry the full
  // value". Read the full value in the page's localStorage instead.
  var STORE_BLOB_KEYS = ['ls.tealium_va', 'ls.tealium_va_treehouse_*', 'ls.seenListings'];
  var STORE_BLOB_LEN = 500;
  var STORE_KEY   = '__tealium_cap';
  var UI_KEY      = '__tealium_cap_ui';
  var FIELDS_KEY  = '__tealium_cap_fields';
  var CUSTOM_KEY  = '__tealium_cap_custom';
  var SOURCES_KEY = '__tealium_cap_sources';
  var PILLS_KEY   = '__tealium_cap_pills';
  var LABELS_KEY  = '__tealium_cap_labels';
  var GROUPS_KEY  = '__tealium_cap_groups';   // which Fields groups are folded shut
  var MIGRATED_KEY = '__tealium_cap_migrated';
  // Cataloguing a key removes it from the Uncatalogued block, so on an existing
  // install — which already has its own tick list saved — a newly catalogued
  // attribute would go from visible-as-noise to invisible. Each release lists the
  // keys it added; they are ticked once, then the version is marked done, so a key
  // you later untick stays unticked. Fresh installs get them via DEFAULT_ON and
  // these passes are no-ops.
  var MIGRATIONS = [
    { v: '4.6', keys: ['odp.interior', 'google_ads_data_redaction', 'google_url_passthrough',
                       'tealium.collect.endpoint', 'cp.__gcl_au'] },
    { v: '5.2', keys: ['rdt_wire:event', 'rdt_wire:id', 'rdt_wire:uuid', 'rdt_wire:click_id',
                       'rdt_wire:em', 'rdt_wire:m.conversionId', 'rdt_wire:m.*',
                       'rdt_wire:opt_out', 'rdt_wire:sh', 'rdt_wire:sw'] },
    { v: '5.5', keys: ['event', 'reddit_pixel_event_id_*', 'fb_event_id_*'] },
    // 5.6 catalogues six more vendor pixels. Every key below was previously
    // either absent or shown as uncatalogued, so an existing install has no
    // opinion on any of them and ticking them takes nothing away.
    { v: '5.6', keys: [
      'cp._fbc', 'cp._gcl_aw', 'cp._gcl_dc', 'cp._awin_awc', 'cp.awc',
      'cp._clck', 'cp._clsk',
      'fb_wire:id', 'fb_wire:ev', 'fb_wire:eid', 'fb_wire:cd[*', 'fb_wire:ud[*',
      'fb_wire:fbp', 'fb_wire:fbc',
      'awin_wire:tt', 'awin_wire:merchant', 'awin_wire:amount', 'awin_wire:cr',
      'awin_wire:ref', 'awin_wire:parts', 'awin_wire:ch', 'awin_wire:vc',
      'awin_wire:testmode', 'awin_wire:cks',
      'uet_wire:ti', 'uet_wire:evt', 'uet_wire:ea', 'uet_wire:ec', 'uet_wire:el',
      'uet_wire:gv', 'uet_wire:gc', 'uet_wire:asc',
      'clarity_wire:e',
      'gads_wire:label', 'gads_wire:value', 'gads_wire:currency_code',
      'gads_wire:oid', 'gads_wire:data', 'gads_wire:gcs', 'gads_wire:gcd',
      'gads_wire:npa', 'gads_wire:auid',
      'ga4_wire:en', 'ga4_wire:tid', 'ga4_wire:cid', 'ga4_wire:sid',
      'ga4_wire:cu', 'ga4_wire:gcs', 'ga4_wire:gcd', 'ga4_wire:npa',
      'ga4_wire:ep.*', 'ga4_wire:epn.*', 'ga4_wire:up.*', 'ga4_wire:pr*',
      'ua_wire:t', 'ua_wire:tid', 'ua_wire:ec', 'ua_wire:ea', 'ua_wire:el'
    ] },
    // 5.9 catalogues what live captures showed sitting in the Uncatalogued block.
    // Every key here was already visible there, so ticking it changes nothing
    // about what you see — only about whether it arrives with a name.
    { v: '5.9', keys: [
      'fb_wire:a', 'fb_wire:cdl', 'fb_wire:ler', 'fb_wire:plt', 'fb_wire:tz',
      'fb_wire:aems', 'fb_wire:iw', 'fb_wire:o', 'fb_wire:tm',
      'gads_wire:en', 'gads_wire:is_vtc', 'gads_wire:pscdl', 'gads_wire:hn',
      'gads_wire:bg', 'gads_wire:cid', 'gads_wire:ipr', 'gads_wire:rmt_tld',
      'gads_wire:guid', 'gads_wire:async', 'gads_wire:fmt', 'gads_wire:rfmt',
      'gads_wire:ept', 'gads_wire:rcb', 'gads_wire:_tu', 'gads_wire:tcfd',
      'ga4_wire:tfd', 'ga4_wire:gaf', 'ga4_wire:rcb', 'ga4_wire:_tu', 'ga4_wire:tcfd',
      'uet_wire:tcf', 'uet_wire:lg', 'uet_wire:rn', 'uet_wire:bo', 'uet_wire:tm',
      'uet_wire:cdb', 'uet_wire:src', 'uet_wire:vids', 'uet_wire:pi',
      'uet_wire:sc', 'uet_wire:sv',
      'rdt_wire:category', 'rdt_wire:name',
      'tci.event_id'
    ] },
    // 6.0 adds the Google tag's current endpoints and GTM's diagnostics ping.
    // Nothing here was ever captured before — these endpoints were not matched at
    // all — so there is no visibility to preserve and the ticks are chosen for
    // usefulness rather than for continuity.
    { v: '6.0', keys: [
      'gads_wire:tid', 'gads_wire:dl', 'gads_wire:dr', 'gads_wire:dt',
      'gads_wire:scrsrc', 'gads_wire:tfd', 'gads_wire:ep.*', 'gads_wire:rnd',
      'gads_wire:apvc', 'gads_wire:ae', 'gads_wire:navt', 'gads_wire:tft',
      'gads_wire:tids', 'gads_wire:gcu', 'gads_wire:gcp', 'gads_wire:gap.fsrc',
      'gtm_wire:id', 'gtm_wire:e', 'gtm_wire:gtm', 'gtm_wire:cv', 'gtm_wire:rv',
      'gtm_wire:tc', 'gtm_wire:t', 'gtm_wire:pid', 'gtm_wire:es', 'gtm_wire:eid',
      'gtm_wire:tr', 'gtm_wire:ti', 'gtm_wire:ut', 'gtm_wire:v',
      'gads_wire:url', 'gads_wire:ref', 'gads_wire:tiba', 'gads_wire:dma',
      'gads_wire:dma_cps', 'gads_wire:gclaw', 'gads_wire:gad_source',
      'gads_wire:ct_cookie_present',
      'ga4_wire:dl', 'ga4_wire:dr', 'ga4_wire:dt', 'ga4_wire:dma', 'ga4_wire:dma_cps',
      'fb_wire:dl', 'fb_wire:rl',
      'uet_wire:p', 'uet_wire:r', 'uet_wire:tl'
    ] }
  ];
  // 6.3 stops hiding most of every vendor payload. Derived from the catalogue so
  // it cannot fall behind it again; re-ticks anything a previous version left
  // catalogued but invisible.
  MIGRATIONS.push({ v: '6.3', keys: wireDefaults() });
  // 7.5 promotes two endpoints the discovery survey turned up on live traffic —
  // PromptWatch's ingest, and GTM's /td ping alongside the /a one already
  // matched — and names the fourteen attributes a pararius.com beacon was still
  // reporting as Uncatalogued. The endpoint keys were never captured at all; the
  // fourteen were visible as uncatalogued and MUST be ticked here, or naming
  // them is what makes them vanish. Listed key by key rather than re-deriving
  // wireDefaults(), which would also re-tick vendor parameters someone has since
  // deliberately turned off.
  MIGRATIONS.push({ v: '7.5', keys: [
    'monthly_income', 'employment_status', 'guarantor', 'age',
    'current_housing_situation', 'preferred_living_situation',
    'number_of_tenants', 'preferred_rent_start_date', 'preferred_contract_period',
    'cp.trace_id', 'cp.latest_search_locations', 'cp.__eoi', 'qp._gl',
    'meta.facebook-domain-verification', 'meta.og:image:type',
    'odp.floor_space', 'odp.construction_type', 'odp.construction_year',
    'odp.upkeep', 'odp.energy_rating',
    'ls.rlv_userid_sharedId*', 'ls.panoramaId', 'ls.panoramaId_expiry',
    'pw_wire:project_id', 'pw_wire:action', 'pw_wire:version',
    'pw_wire:payload.href', 'pw_wire:payload.referrer',
    'pw_wire:payload.locale', 'pw_wire:payload.timezone',
    'gtm_wire:seq', 'gtm_wire:exp', 'gtm_wire:dl', 'gtm_wire:tdp',
    'gtm_wire:frm', 'gtm_wire:rtg', 'gtm_wire:slo', 'gtm_wire:hlo',
    'gtm_wire:lst', 'gtm_wire:bt', 'gtm_wire:ct', 'gtm_wire:jsp', 'gtm_wire:pcid'
  ] });
  // 8.2 names the five attributes a live capture was still reporting as
  // Uncatalogued: the two remaining members of Google's _gcl_* cookie family and
  // the __ misspelling of each, plus the two custom UDOs that feed the Meta tags.
  // Every one of them was visible before it had a name, so every one is ticked —
  // otherwise cataloguing them is the thing that hides them.
  MIGRATIONS.push({ v: '8.2', keys: [
    'cp._gcl_gs', 'cp.__gcl_aw', 'cp.__gcl_gs',
    'meta.pageview_name', 'meta.external_ids'
  ] });
  // 8.4 adds the Addrevenue affiliate pixel — track.js's conversion post to
  // /t and its keep-alive ping to /ajax/heartbeat. Neither endpoint was
  // matched before, so there is no visibility to preserve; every key is
  // ticked so the vendor shows up in full the first time it's seen.
  MIGRATIONS.push({ v: '8.4', keys: [
    'addrevenue_wire:value', 'addrevenue_wire:currency', 'addrevenue_wire:orderId',
    'addrevenue_wire:type', 'addrevenue_wire:url', 'addrevenue_wire:advertiserId',
    'addrevenue_wire:channelId', 'addrevenue_wire:clickId', 'addrevenue_wire:version',
    'addrevenue_wire:fromTrackJs'
  ] });
  // 8.9 completes Addrevenue: the four lookup endpoints track.js and
  // mastertag.js call before a conversion can be sent, plus the /t fields
  // sendEvent() only attaches when it has them. The lookup rows were visible
  // before as uncatalogued discovery hits, so ticking their keys is what keeps
  // them visible now that they have names.
  MIGRATIONS.push({ v: '8.9', keys: [
    'addrevenue_wire:market', 'addrevenue_wire:clickRef',
    'addrevenue_wire:affiliateGclid', 'addrevenue_wire:affiliateUtmSource',
    'addrevenue_wire:wctid', 'addrevenue_wire:gclid',
    'addrevenue_wire:gbraid', 'addrevenue_wire:wbraid',
    'addrevenue_wire:discountCodes', 'addrevenue_wire:crossDeviceId',
    'addrevenue_wire:shopifyEvent', 'addrevenue_wire:code'
  ] });
  // 9.1 names four Meta parameters a live capture was still reporting as
  // Uncatalogued: the three advanced-matching siblings of ud[* and the Event
  // Setup Tool marker. All four were visible before they had a name, so all
  // four are ticked — otherwise cataloguing them is the thing that hides them.
  MIGRATIONS.push({ v: '9.1', keys: [
    'fb_wire:cud[*', 'fb_wire:ncud[*', 'fb_wire:aud[*', 'fb_wire:cs_est'
  ] });
  // 9.2 adds Thribee. The endpoint was never matched, so nothing was visible
  // before and there is no visibility to preserve; every key is ticked so the
  // vendor shows up whole the first time one of its hits is ever seen.
  MIGRATIONS.push({ v: '9.2', keys: [
    'thribee_wire:cod', 'thribee_wire:_c', 'thribee_wire:_v', 'thribee_wire:sid',
    'thribee_wire:_dc', 'thribee_wire:_sr', 'thribee_wire:_t', 'thribee_wire:_sv',
    'thribee_wire:_z', 'thribee_wire:lbl', 'thribee_wire:url', 'thribee_wire:sadid',
    'thribee_wire:ref', 'thribee_wire:ttl', 'thribee_wire:sr', 'thribee_wire:vp',
    'thribee_wire:ul', 'thribee_wire:de'
  ] });
  // 9.3 claims three endpoints the discovery survey found on live traffic.
  //
  // Reddit's POST /rp and Google's /ccm/form-data were both VISIBLE as discovery
  // rows before this release, so their keys must be ticked or naming them is
  // what makes them disappear. The Meta CAPI Gateway was visible the same way,
  // and its every key is ticked for the same reason.
  // 9.8 adds Snapchat, TikTok and LinkedIn. All three were visible as
  // discovery rows before this release, so every key is ticked, for the same
  // reason as 9.6. Read off the groups themselves rather than listed again:
  // there are over two hundred, and a copy here would drift from the catalogue.
  MIGRATIONS.push({ v: '9.8', keys: (function () {
    var out = [];
    CATALOGUE.forEach(function (g) {
      if (['snap_wire', 'tiktok_wire', 'li_wire'].indexOf(g.id) < 0) return;
      g.keys.forEach(function (k) { out.push(qid(g, k)); });
    });
    return out;
  })() });
  // 9.6 adds OpenAI's pixel. The events endpoint was visible as a discovery row
  // before this release, so every key is ticked — naming a parameter must never
  // be the thing that hides it.
  MIGRATIONS.push({ v: '9.6', keys: [
    'openai_wire:pid', 'openai_wire:st', 'openai_wire:sv', 'openai_wire:t',
    'openai_wire:ec', 'openai_wire:obref', 'openai_wire:oppref',
    'openai_wire:type', 'openai_wire:custom_event_name', 'openai_wire:timestamp_ms',
    'openai_wire:id', 'openai_wire:source_url', 'openai_wire:referrer_url',
    'openai_wire:opt_out', 'openai_wire:data.type', 'openai_wire:data.amount',
    'openai_wire:data.currency', 'openai_wire:data.plan_id',
    'openai_wire:data.contents',
    'openai_wire:user.in.*', 'openai_wire:user.fm.*', 'openai_wire:user.ht.*',
    'openai_wire:user.js.*',
    'openai_wire:data.schema_version', 'openai_wire:data.consent',
    'openai_wire:data.config.automatic_advanced_matching',
    'openai_wire:data.dropped_event_count', 'openai_wire:data.dropped_event_details',
    'openai_wire:data.dropped_event_reason_counts.*',
    'openai_wire:data.dropped_event_name_counts.*',
    'openai_wire:data.dropped_event_phase_counts.*',
    'openai_wire:data.is_first_visit_in_session',
    'openai_wire:data.is_first_consent_grant_in_session',
    'openai_wire:events'
  ] });
  MIGRATIONS.push({ v: '9.3', keys: [
    'rdt_wire:aaid', 'rdt_wire:idfa', 'rdt_wire:partner_version', 'rdt_wire:drfr',
    'rdt_wire:dpm', 'rdt_wire:dpcc', 'rdt_wire:dprc', 'rdt_wire:mthd', 'rdt_wire:pm',
    'gads_wire:ec_mode', 'gads_wire:em', 'gads_wire:emd', 'gads_wire:ecsid',
    'gads_wire:ecsid2', 'gads_wire:gclaw_src', 'gads_wire:gclgs', 'gads_wire:gclst',
    'gads_wire:gcllp', 'gads_wire:did', 'gads_wire:gdid',
    'fbcapi_wire:cee', 'fbcapi_wire:event_name', 'fbcapi_wire:event_id',
    'fbcapi_wire:fb.pixel_id', 'fbcapi_wire:fb.fbp', 'fbcapi_wire:fb.fbc',
    'fbcapi_wire:website_context.location', 'fbcapi_wire:website_context.referrer',
    'fbcapi_wire:website_context.isInIFrame',
    'fbcapi_wire:fb.advanced_matching.*', 'fbcapi_wire:fb.alternative_advanced_matching.*',
    'fbcapi_wire:custom_data.*', 'fbcapi_wire:conversion_value.value',
    'fbcapi_wire:conversion_value.currency', 'fbcapi_wire:fb.search_string',
    'fbcapi_wire:fb.dynamic_product_ads.content_ids',
    'fbcapi_wire:fb.dynamic_product_ads.content_type', 'fbcapi_wire:smart_setup.*'
  ] });
  // 9.9 names the UTM query parameters. Each was visible as uncatalogued on any
  // campaign landing, so each is ticked — naming it must not be what hides it.
  MIGRATIONS.push({ v: '9.9', keys: [
    'qp.utm_source', 'qp.utm_medium', 'qp.utm_campaign', 'qp.utm_term',
    'qp.utm_content', 'qp.utm_id', 'qp.utm_source_platform',
    'qp.utm_creative_format', 'qp.utm_marketing_tactic'
  ] });
  // 10.0 names the 28 uncatalogued keys above (TICKED_10_0) and claims two
  // endpoints the discovery survey had as rows: Google Ad Manager's ad request
  // and Dignify's widget config. Their wire keys are ticked minus WIRE_NOISE,
  // so GAM's screen/viewport block stays one click away instead of flooding
  // every SERP.
  MIGRATIONS.push({ v: '10.0', keys: TICKED_10_0.concat((function () {
    var out = [];
    CATALOGUE.forEach(function (g) {
      if (['gam_wire', 'dignify_wire'].indexOf(g.id) < 0) return;
      var noise = (WIRE_NOISE['*'] || []).concat(WIRE_NOISE[g.id] || []);
      g.keys.forEach(function (k) { if (noise.indexOf(k) < 0) out.push(qid(g, k)); });
    });
    return out;
  })()) });
  MIGRATIONS.push({ v: '10.2', keys: TICKED_10_2 });
  MIGRATIONS.push({ v: '10.5', keys: TICKED_10_5 });
  MIGRATIONS.push({ v: '10.12', keys: TICKED_10_12 });
  MIGRATIONS.push({ v: '10.15', keys: TICKED_10_15 });
  MIGRATIONS.push({ v: '10.16', keys: TICKED_10_16 });
  MIGRATIONS.push({ v: '10.18', keys: TICKED_10_18 });
  // ───────────────────────────────────────────────────────────────────────────
  // Storage — localStorage so captures survive tab closes and span tabs.
  // Clear between test runs.
  // ───────────────────────────────────────────────────────────────────────────
  function ls(k, fallback) {
    try { var v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); }
    catch (e) { return fallback; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function load() { return ls(STORE_KEY, []); }
  // Beacon rows are an order of magnitude bigger than utag rows, so hitting the
  // quota is an expected outcome rather than an exceptional one. Drop the oldest
  // half and retry instead of silently losing the write (which is what the bare
  // lsSet did — the catch swallowed it and captures just stopped accumulating).
  function save(rows) {
    rows = rows.slice(-MAX_ROWS);
    // An unwrapped first-party collect POST is ~12KB, so 500 of them would be far
    // past the quota. Bound the store by BYTES as well as rows, and pay for it by
    // dropping the oldest captures whole rather than by stripping fields from the
    // newest — a complete capture you can trust beats a mutilated one, and which
    // fields would have gone is not a choice this code should be making for you.
    var json = JSON.stringify(rows), evicted = 0;
    while (json.length > MAX_BYTES && rows.length > 1) {
      var keep = Math.max(1, rows.length - Math.ceil(rows.length / 4));
      evicted += rows.length - keep;
      rows = rows.slice(-keep);
      json = JSON.stringify(rows);
    }
    if (evicted) {
      console.log('%c[CAP] store at its ' + Math.round(MAX_BYTES / 1000) + 'KB limit — dropped the ' +
        evicted + ' oldest captures, ' + rows.length + ' kept', 'color:#ffa726;font-weight:bold');
    }
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(rows));
        return rows;
      } catch (e) {
        rows = rows.slice(Math.ceil(rows.length / 2));
        if (!rows.length) return rows;
        console.log('%c[CAP] store full — dropped the oldest captures, ' + rows.length + ' kept',
          'color:#ffa726;font-weight:bold');
      }
    }
    return rows;
  }
  // Which of the two sources is live. Unticking one stops it being recorded AND
  // hides what was already recorded; ticking it again brings those rows back.
  // 'disc' is absent from an existing install's saved object, and undefined is
  // not false, so discovery arrives switched on without a migration.
  function sources() {
    var s = ls(SOURCES_KEY, null);
    if (!s || typeof s !== 'object') { s = { udo: true, net: true, disc: true }; lsSet(SOURCES_KEY, s); }
    return s;
  }
  function setSource(k, on) { var s = sources(); s[k] = !!on; lsSet(SOURCES_KEY, s); }
  // ───────────────────────────────────────────────────────────────────────────
  // PILL MUTING — the legend chips are switches, one per row type.
  //
  // Same contract as the Sources switches above, because two controls that look
  // alike must behave alike: muting PAUSES capture as well as hiding. A muted
  // vendor stops eating the row budget, and rows captured while it was on come
  // back when you unmute it. Stored as the muted list rather than the enabled
  // one, so a vendor added in a later version arrives switched on.
  // ───────────────────────────────────────────────────────────────────────────
  // Explanations ride in a third column, on by default: knowing what a
  // parameter MEANS is most of the value of reading one, and a console cannot
  // show it any other way — %c takes a restricted CSS subset with no HTML, no
  // title attribute and no pseudo elements, so there is nowhere to hang a
  // tooltip. Every label is written to fit COL_LABEL so the column never
  // truncates in practice; __capLabels(false) drops it for a compact two-column
  // view, and __capExplain() prints the same text as a lookup table.
  function labelsInline() { return ls(LABELS_KEY, true) !== false; }
  function setLabelsInline(on) { lsSet(LABELS_KEY, !!on); }
  function mutedPills() {
    var a = ls(PILLS_KEY, []);
    return Array.isArray(a) ? a : [];
  }
  function pillOn(key) { return !key || mutedPills().indexOf(key) < 0; }
  // Fields groups fold. The default is what the group is FOR: the unscoped
  // groups are the UDO attributes you tick by hand and they open; the scoped
  // wire groups are a vendor's whole payload — 52 parameters for GA4 alone,
  // ticked by subtraction and rarely touched — and they start folded, or the
  // picker opens on a thousand-pixel scroll of things nobody was looking for.
  function foldedGroups() {
    var m = ls(GROUPS_KEY, null);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  }
  function groupFolded(g) {
    var v = foldedGroups()[g.name];
    return v == null ? !!g.scope : !!v;
  }
  function setGroupFolded(g, folded) {
    var m = foldedGroups();
    m[g.name] = !!folded;
    lsSet(GROUPS_KEY, m);
  }
  function setPillMuted(key, muted) {
    var a = mutedPills(), i = a.indexOf(key);
    if (muted && i < 0) a.push(key);
    if (!muted && i >= 0) a.splice(i, 1);
    lsSet(PILLS_KEY, a);
  }
  // The switch a row answers to. Vendors are keyed by endpoint id so the key is
  // the same one VENDOR_PILL uses; utag calls collapse to view/link because that
  // is what the legend offers, and a custom utag event is an interaction.
  function pillKey(row) {
    if (!row) return '';
    if (kindOf(row) === 'net') {
      if (row._type === 'visitor') return 'visitor';
      if (row._type === 'pixel') return (row._net && row._net.endpoint) || 'pixel';
      return 'beacon';
    }
    return row._type === 'view' ? 'view' : 'link';
  }
  // Rows captured by v4.x carry no _kind, and every one of them is a utag event.
  function kindOf(r) { return r && r._kind === 'net' ? 'net' : 'udo'; }
  function sourceOn(kind) {
    if (kind === 'disc') return sources().disc !== false;
    return sources()[kind === 'net' ? 'net' : 'udo'] !== false;
  }
  function customKeys() { return ls(CUSTOM_KEY, []); }
  function groups() {
    var g = CATALOGUE.slice();
    var c = customKeys();
    if (c.length) g = g.concat([{ name: 'Custom', keys: c }]);
    return g;
  }
  // A scoped group's keys are stored and ticked under a qualified id, so a generic
  // wire name ('event', 'id') can never collide with an attribute of the same name
  // in another group.
  function qid(g, k) { return g.id ? g.id + ':' + k : k; }
  // No row means "every group" — the Fields picker and the CSV header want the
  // whole catalogue, it is only a concrete row that has a scope to satisfy.
  function groupApplies(g, row) {
    if (!g.scope) return true;
    if (!row) return true;
    var ep = row._net && row._net.endpoint;
    return !!ep && g.scope.endpoint.indexOf(ep) >= 0;
  }
  // The groups that apply to a row, SCOPED ONES FIRST. A scoped key is a more
  // specific claim than a generic entry of the same name, so on an rp.gif hit
  // 'event' is Reddit's event name; on any other row it is the generic Event
  // attribute. Whichever group claims a key first is the one that displays it.
  function groupsFor(row) {
    var applying = groups().filter(function (g) { return groupApplies(g, row); });
    if (!row) return applying;
    return applying.filter(function (g) { return !!g.scope; })
           .concat(applying.filter(function (g) { return !g.scope; }));
  }
  function allKeysFor(row) {
    var out = [];
    groupsFor(row).forEach(function (g) {
      g.keys.forEach(function (k) { if (out.indexOf(k) < 0) out.push(k); });
    });
    return out;
  }
  // Which keys are DISPLAYED for a given row: ticked, and in a group that applies.
  function displayMatcher(row) {
    var on = enabledSet(), keys = [];
    groupsFor(row).forEach(function (g) {
      g.keys.forEach(function (k) { if (on[qid(g, k)]) keys.push(k); });
    });
    return makeMatcher(keys);
  }
  // A wildcard catalogue entry has to label the keys it MATCHES, not just its own
  // literal spelling. Rows carry concrete names — ep.currency, timing.ttfb,
  // ls.rlv_userid_sharedId_exp — so an exact lookup found nothing and every
  // wildcard label written since 'ep.*' has been showing up only in the picker,
  // never on the row it was written for. Longest prefix wins, so a specific
  // entry is never shadowed by a broader one in the same group.
  function labelFor(g, k) {
    if (!g.labels) return '';
    if (g.labels[k]) return g.labels[k];
    var best = '', bestLen = -1;
    for (var e in g.labels) {
      if (e.charAt(e.length - 1) !== '*') continue;
      var p = e.slice(0, -1);
      if (p.length > bestLen && k.indexOf(p) === 0) { best = g.labels[e]; bestLen = p.length; }
    }
    return best;
  }
  // Human-readable where a label exists, but never at the cost of the literal
  // name: that is what you paste into Tealium or search the Network tab for.
  // Where the explanations live now that they are not on every row: a reference
  // you consult once, rather than a column you read past forty times a hit.
  // Returns the groups matching a name/id fragment, or every scoped group.
  function explainGroups(which) {
    var all = groups().filter(function (g) { return !!g.scope; });
    if (!which) return all;
    var q = String(which).toLowerCase();
    var hit = all.filter(function (g) {
      return (g.id && g.id.toLowerCase().indexOf(q) >= 0) ||
             g.name.toLowerCase().indexOf(q) >= 0 ||
             (g.scope.endpoint || []).some(function (e) { return e.toLowerCase().indexOf(q) >= 0; });
    });
    return hit;
  }
  // A migration is recorded as done ONLY once its keys are verifiably in the
  // stored list. lsSet swallows write failures — a full quota is entirely
  // possible here, since the capture store is allowed to reach MAX_BYTES — and
  // the previous version marked the release done regardless. That turned one
  // failed write into a permanent state: the ticks never applied, the version
  // was recorded, and it was never retried. The symptom was a vendor row
  // printing a single parameter out of thirty with no indication why.
  function runMigrations() {
    try {
      var done = ls(MIGRATED_KEY, []);
      var changed = false;
      MIGRATIONS.forEach(function (m) {
        if (done.indexOf(m.v) >= 0) return;
        setEnabledMany(m.keys, true);
        var now = {};
        (ls(FIELDS_KEY, []) || []).forEach(function (k) { now[k] = true; });
        var stuck = m.keys.every(function (k) { return now[k]; });
        if (!stuck) {
          console.log('%c[CAP] could not save field defaults for ' + m.v +
            '%c  storage may be full — run __capClear() then reload',
            'background:#e53935;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold',
            'color:#999');
          return;                       // not done: retried on the next load
        }
        done.push(m.v);
        changed = true;
      });
      if (changed) lsSet(MIGRATED_KEY, done);
    } catch (e) {}
  }
  function enabledSet() {
    var arr = ls(FIELDS_KEY, null);
    if (!arr) { arr = DEFAULT_ON.slice(); lsSet(FIELDS_KEY, arr); }
    var s = {};
    arr.forEach(function (k) { s[k] = true; });
    return s;
  }
  // Turns a list of catalogue entries into a test for concrete payload keys.
  // Entries ending in '*' match by prefix; everything else must match exactly.
  function makeMatcher(keys) {
    var exact = {}, prefixes = [];
    keys.forEach(function (k) {
      if (k.charAt(k.length - 1) === '*') prefixes.push(k.slice(0, -1));
      else exact[k] = true;
    });
    return function (k) {
      if (exact[k]) return true;
      for (var i = 0; i < prefixes.length; i++) {
        if (k.indexOf(prefixes[i]) === 0) return true;
      }
      return false;
    };
  }
  function enabledMatcher() { return makeMatcher(Object.keys(enabledSet())); }
  function setEnabled(k, on) { setEnabledMany([k], on); }
  // One read and one write for the whole list. Doing it per key meant a
  // migration ticking 229 keys performed 229 parse/stringify/write cycles
  // against localStorage — slow, and 229 separate chances to hit the quota.
  function setEnabledMany(keys, on) {
    var arr = ls(FIELDS_KEY, DEFAULT_ON.slice());
    var idx = {};
    arr.forEach(function (k) { idx[k] = true; });
    keys.forEach(function (k) {
      if (on && !idx[k]) { arr.push(k); idx[k] = true; }
      else if (!on && idx[k]) { delete idx[k]; }
    });
    if (!on) arr = arr.filter(function (k) { return idx[k]; });
    lsSet(FIELDS_KEY, arr);
    return arr;
  }
  // ───────────────────────────────────────────────────────────────────────────
  // DOM watch — remembers the element that was engaged with and the
  // data-analytics payload its markup carried at that moment.
  //
  // Why this matters: data-analytics attributes are rendered server-side. When a
  // component toggles state client-side without a reload (the favourite button
  // does exactly this), the attribute is not rewritten, so the tracked event can
  // describe the state the page was BUILT in rather than the state it is in.
  // Recording both sides is the only way to see that divergence.
  // ───────────────────────────────────────────────────────────────────────────
  // Correlation is primarily DETERMINISTIC, not time-based. Our listener runs in
  // the capture phase on window, i.e. before any site handler. While a click is
  // dispatching, `activeClick` is set; it is cleared on the next task, after the
  // whole dispatch has unwound. So a utag call made by the element's own handler
  // is linked with certainty — same dispatch, no guessing.
  //
  // `lastClick` is only a fallback for tracking that fires from an async callback
  // (after a fetch, or once a modal has rendered), where the dispatch has already
  // ended. Those attachments are corroborated against the fields that do not
  // change with component state, and are labelled so they are never mistaken for
  // the certain kind.
  var activeClick = null;
  var lastClick = null;
  var CLICK_WINDOW_MS = 2000;   // fallback only
  function describe(node) {
    if (!node || !node.tagName) return null;
    var cls = (typeof node.className === 'string' ? node.className : '') || '';
    var out = {
      tag: node.tagName.toLowerCase(),
      classes: cls,
      text: (node.textContent || '').trim().slice(0, 80)
    };
    if (node.getAttribute) {
      var ap = node.getAttribute('aria-pressed');
      var al = node.getAttribute('aria-label');
      if (ap != null) out.aria_pressed = ap;
      if (al != null) out.aria_label = al;
    }
    return out;
  }
  function watchClicks() {
    ['pointerdown', 'click'].forEach(function (ev) {
      window.addEventListener(ev, function (e) {
        try {
          var path = (e.composedPath && e.composedPath()) || [e.target];
          if (hostEl && path.indexOf(hostEl) >= 0) return;   // ignore this widget
          var holder = null;
          for (var i = 0; i < path.length; i++) {
            if (path[i] && path[i].getAttribute && path[i].getAttribute('data-analytics')) {
              holder = path[i]; break;
            }
          }
          var raw = holder ? holder.getAttribute('data-analytics') : null;
          var parsed = null;
          if (raw) {
            try { parsed = JSON.parse(raw); } catch (err) { parsed = { _unparsed: raw }; }
          }
          var form = null;
          try {
            var f = (holder || path[0]);
            f = f && f.closest ? f.closest('form') : null;
            if (f) form = { action: f.getAttribute('action'), method: f.getAttribute('method') };
          } catch (err) {}
          var info = {
            at: new Date().getTime(),
            analytics: parsed,
            element: describe(holder) || describe(path[0]),
            target: describe(path[0]),
            form: form
          };
          activeClick = info;
          lastClick = info;
          // Cleared on the next task — by then the click has finished dispatching
          // through every handler, so anything still calling utag is asynchronous.
          setTimeout(function () { if (activeClick === info) activeClick = null; }, 0);
        } catch (err) {}
      }, true);
    });
  }
  // Only interactions carry an engaged element. A page view is not caused by the
  // element that happens to have been clicked most recently — attaching markup to
  // one would imply a causal link that isn't there. View-typed events that closely
  // follow a click still get a one-line note (useful for the odd click-triggered
  // pseudo-view, e.g. the External listing mail alert artifact), but no
  // data-analytics block and no mismatch checks.
  function same(x, y) {
    return x != null && y != null && String(x).toLowerCase() === String(y).toLowerCase();
  }
  function differs(x, y) {
    return x != null && y != null && String(x).toLowerCase() !== String(y).toLowerCase();
  }
  function attachDom(row, d, type) {
    var src = null, link = '';
    if (activeClick) {
      src = activeClick;
      link = 'direct';                      // same click dispatch — certain
    } else if (lastClick && (new Date().getTime() - lastClick.at) <= CLICK_WINDOW_MS) {
      src = lastClick;
      link = 'async';                       // fired after the dispatch ended
    }
    if (!src) return;
    var age = new Date().getTime() - src.at;
    if (String(type).toLowerCase() === 'view') {
      var e0 = src.element;
      row._afterClick = (link === 'direct' ? 'emitted during a click on ' : age + 'ms after a click on ') +
        (e0 ? '<' + e0.tag + '>' + (e0.text ? ' “' + e0.text.slice(0, 40) + '”' : '') : 'an unknown element');
      return;
    }
    var a = src.analytics;
    // For an async attachment the dispatch link is gone, so corroborate against
    // the fields that do NOT change with component state. interaction_id and
    // element_text are deliberately excluded — those are exactly the ones that go
    // stale, and using them to confirm the pairing would hide the bug we are
    // looking for.
    if (link === 'async' && a) {
      var ok = (a.component_name == null || same(a.component_name, d['component_name'])) &&
               (a.element_type   == null || same(a.element_type,   d['element_type']));
      if (!ok) link = 'unverified';
    }
    var dom = { analytics: a, element: src.element, form: src.form, after_ms: age, link: link };
    // Compared case-insensitively so the extension's lowercasing is not reported
    // as a difference. Real staleness shows up as different words, not case.
    if (a && link !== 'unverified') {
      var flags = [];
      if (differs(a.interaction_id, d['interaction_id'])) {
        flags.push('interaction_id — DOM "' + a.interaction_id + '" vs payload "' + d['interaction_id'] + '"');
      }
      if (differs(a.element_text, d['element_text'])) {
        flags.push('element_text — DOM "' + a.element_text + '" vs payload "' + d['element_text'] + '"');
      }
      if (flags.length) dom.mismatch = flags;
    }
    row._dom = dom;
  }
  // ───────────────────────────────────────────────────────────────────────────
  // Row building — stores every catalogued key that is present
  // ───────────────────────────────────────────────────────────────────────────
  // One pass over the payload: catalogued keys are stored, the rest are
  // recorded as uncatalogued. Small payloads (bridge pushes, dataLayer relays)
  // are exactly the interesting ones and the catalogue never covers them, so
  // keep their raw key/value pairs verbatim. Big payloads only get the key
  // names, to stay inside the localStorage quota.
  // Shared by both sources so a beacon parameter is grouped, filtered and
  // exported under exactly the same rules as the utag attribute it came from.
  function splitPayload(row, d, rawMax, clip) {
    var isKnown   = makeMatcher(allKeysFor(row));
    var isBlocked = makeMatcher(BLOCKLIST);
    var isBlob    = makeMatcher(STORE_BLOB_KEYS);
    var extra = {}, n = 0, empty = [];
    Object.keys(d).forEach(function (k) {
      if (isBlocked(k)) return;
      var v = d[k];
      // A parameter sent with no value still went over the wire and still counts
      // towards the total, so it cannot simply vanish — that is what made a row
      // read "30 parameters" while showing 17. It carries nothing worth a line of
      // its own, so the NAMES are kept and reported together.
      if (v === undefined || v === null || v === '') { empty.push(k); return; }
      if (clip) v = clipValue(v, clip);
      if (isBlob(k)) v = clipValue(v, STORE_BLOB_LEN);
      if (isKnown(k)) { row.data[k] = v; }
      else { extra[k] = v; n++; }
    });
    if (n) {
      row._uncat = n;
      row._extra = (Object.keys(d).length <= rawMax)
        ? extra
        : Object.keys(extra).slice(0, 60);
    }
    if (empty.length) {
      row._empty_n = empty.length;
      row._empty = empty.slice(0, 40);
    }
  }
  function clipValue(v, max) {
    var s = (typeof v === 'object') ? JSON.stringify(v) : v;
    if (typeof s === 'string' && s.length > max) return s.slice(0, max) + '…';
    return v;
  }
  function build(via, type, d) {
    d = d || {};
    var row = {
      _time: new Date().toISOString().slice(11, 23),
      _kind: 'udo',
      _via: via, _type: type,
      _path: location.pathname, _host: location.hostname,
      _fields: Object.keys(d).length,
      data: {}
    };
    splitPayload(row, d, RAW_MAX_FIELDS, 0);
    attachDom(row, d, type);
    return row;
  }
  function asText(v) { return (typeof v === 'object') ? JSON.stringify(v) : String(v); }
  function fmtValue(v) {
    var s = asText(v);
    return s.length > MAX_VALUE_LEN ? s.slice(0, MAX_VALUE_LEN) + '…' : s;
  }
  function pad(s, n) { while (s.length < n) s += ' '; return s; }
  // Column widths for the payload table. VALUE is a ceiling, not a fixed size:
  // a group whose values are all short stays narrow, and only a group with a
  // genuinely long value pays for it. 58 clears every real value I have seen on
  // the wire — the longest, Google's uafvl client-hint list, is 58 characters —
  // so in practice nothing is cut. Anything longer is clipped for display ONLY;
  // exports always carry the full value.
  var COL_VALUE = 58;
  // Hard ceiling on every label in the CATALOGUE above. A label longer than this
  // is cut mid-word with an ellipsis, which is worse than a shorter label that
  // finishes its thought — the whole point of the column is to be readable at a
  // glance. Keep new labels at 48 characters or fewer; run
  // __capLabelAudit() in the console to list any that are not.
  var COL_LABEL = 48;
  // Whole-line ceiling for a table row with a description column. Without it,
  // a long key plus a long value plus a label ran past the console's width and
  // the description wrapped onto a line of its own, under the key column
  // (tealium.collect.dataEnrichment next to the 58-character collect URL did
  // exactly that). 132 fits a default-width DevTools console docked at the
  // bottom of a laptop screen. When a row would not fit, the VALUE column gives
  // way first, down to COL_VALUE_MIN, and only then the description.
  var LINE_MAX = 132;
  var COL_VALUE_MIN = 24;
  // Widths for the value and description columns of one group, so the whole
  // row stays within LINE_MAX. keyW is never cut (see the note in print()).
  function columnWidths(keyW, valW, labelLens) {
    var labW = Math.min(COL_LABEL, Math.max.apply(null, [0].concat(labelLens)));
    var room = LINE_MAX - (2 + keyW + 2 + 2);       // indent, two gutters
    var v = Math.max(Math.min(valW, room - labW), Math.min(valW, COL_VALUE_MIN));
    var l = Math.max(0, Math.min(labW, room - v));
    return { value: v, label: l };
  }
  // Pad to width, or cut with an ellipsis when too long.
  function fit(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : pad(s, n);
  }
  // Same, without the padding — for a final column, where trailing spaces would
  // just be invisible noise in a copied line.
  function clip(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }
  // ── Pill styling ───────────────────────────────────────────────────────────
  function hexRgb(h) {
    h = String(h || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return isNaN(n) ? [0, 0, 0] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  // Text colour is derived, never configured, so a brand colour can be dropped
  // into VENDOR_PILL without also having to work out whether it needs white or
  // black text. WCAG relative luminance; the threshold is tuned by eye for pill
  // sizes rather than for body text.
  function textOn(hex) {
    var c = hexRgb(hex).map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) > 0.42 ? '#111' : '#fff';
  }
  // Mixed toward white rather than a fixed light grey, so the ring always reads
  // as the same hue as the pill it surrounds.
  function lighten(hex, f) {
    var c = hexRgb(hex).map(function (v) { return Math.round(v + (255 - v) * f); });
    return 'rgb(' + c.join(',') + ')';
  }
  function pillCss(colour, ring) {
    return 'background:' + colour + ';color:' + textOn(colour) +
           ';padding:1px 6px;border-radius:3px;font-weight:bold' +
           (ring ? ';border:2px solid ' + lighten(colour, 0.55) + ';letter-spacing:.4px' : '');
  }
  // A vendor pill carries the vendor's brand colour and its name; Tealium's own
  // traffic keeps cyan (collect) and indigo (visitor lookup); utag calls get
  // green plus a ring — see VENDOR_PILL for why.
  function pillFor(row) {
    var key = pillKey(row);
    if (row._kind === 'net') {
      if (row._type === 'visitor') return { colour: PILL_VISITOR, tag: 'VISITOR', ring: false, key: key };
      if (row._type === 'pixel') {
        var v = VENDOR_PILL[row._net && row._net.endpoint];
        return { colour: (v && v.colour) || PILL_VENDOR_FALLBACK,
                 tag: (v && v.tag) || 'PIXEL', ring: false, key: key };
      }
      // 'SENT', not 'BEACON': VIEW and LINK are what the site ASKED utag to
      // track; this is what Tealium actually SENT to its servers. The word
      // carries that contrast without anyone needing to know what a beacon is.
      // The internal key stays 'beacon', so saved mute settings still apply.
      return { colour: PILL_BEACON, tag: 'SENT', ring: false, key: key };
    }
    return {
      colour: row._via === 'recovered' ? PILL_RECOVERED
            : row._type === 'view' ? PILL_VIEW : PILL_LINK,
      tag: row._type.toUpperCase(),
      ring: true,
      key: key
    };
  }
  // ── The inline fired-by chip ───────────────────────────────────────────────
  // Attribution used to live inside the collapsed group, which meant the one
  // question worth asking of a wall of rows — WHO fired this — could only be
  // answered one expand at a time. It rides the headline instead, immediately
  // after the vendor pill so the two colours sit side by side: on a healthy
  // Tealium site every chip is the same cyan, and the GTM-grey one halfway down
  // is the double-count you were looking for.
  //
  // Returns null when there is nothing worth a chip, so unattributed rows (every
  // PerformanceObserver replay) stay quiet rather than printing a wall of
  // identical greys that would drown the signal.
  // Two filled pills side by side read as two labels of equal weight, and the
  // row only has one identity — the vendor. So the container is coloured TEXT,
  // bold, carrying the same hue its pill would have. Same signal, a quarter of
  // the ink, and the vendor pill stays the loudest thing on the line.
  //
  // Colours are picked for text on a console background rather than for a filled
  // chip: GTM's own #5f6368 and a slate #546e7a are legible inside a coloured box
  // and nearly invisible as bare glyphs on dark.
  var CHIP_PAGE     = '#90a4ae';  // fired by the page's own code, no container
  var CHIP_CONFLICT = '#ff5252';  // stack and payload name different containers
  function firedByChip(nn) {
    if (!nn || !nn.fired_by) return null;
    if (nn.fired_by_conflict) {
      var stack = containerShort(nn.fired_by_id) || nn.fired_by;
      var said  = containerShort(nn.fired_by_declared);
      return { text: '⚠ ' + stack + (said ? ' ≠ ' + said : ''), colour: CHIP_CONFLICT };
    }
    if (nn.fired_by_id) {
      var c = containerById(nn.fired_by_id);
      return { text: (c && c.short) || nn.fired_by,
               colour: (c && c.colour) || CHIP_PAGE,
               // No stack, so the container is whatever the payload named. Real
               // evidence, but weaker than a live stack, and the chip should not
               // claim more than it knows.
               faint: nn.fired_by_how === 'unknown' };
    }
    if (nn.fired_by_how === 'page') return { text: 'page', colour: CHIP_PAGE };
    return null;
  }
  function containerShort(id) {
    var c = containerById(id);
    return c ? c.short : '';
  }
  function chipCss(colour, faint) {
    return 'color:' + colour + ';font-weight:bold' + (faint ? ';opacity:.7' : '');
  }
  // The legend, and the switch list — one array so a vendor added to
  // VENDOR_PILL becomes a working switch without being registered anywhere else.
  function legendPills() {
    var out = [
      { key: 'view',    tag: 'VIEW',    colour: PILL_VIEW,    ring: true,  note: 'utag.view calls' },
      { key: 'link',    tag: 'LINK',    colour: PILL_LINK,    ring: true,  note: 'utag.link / track calls' },
      { key: 'beacon',  tag: 'SENT',    colour: PILL_BEACON,  ring: false,
        note: 'what Tealium actually sent to its servers (vs. what the site asked for in VIEW/LINK)' },
      { key: 'visitor', tag: 'VISITOR', colour: PILL_VISITOR, ring: false, note: 'Tealium visitor-service lookups' }
    ];
    Object.keys(VENDOR_PILL).forEach(function (ep) {
      var v = VENDOR_PILL[ep];
      out.push({ key: ep, tag: v.tag, colour: v.colour, ring: false, note: ep + ' pixels' });
    });
    return out;
  }
  function print(row, legs) {
    var on = enabledSet();
    var isOn = displayMatcher(row);
    var pill = pillFor(row);
    var colour = pill.colour;
    var legCount = legs ? legs.length + 1 : 0;
    var gm = row._kind === 'net' && row._net && row._net.group ? groupMeta[row._net.group] : null;
    var repeat = gm && gm.repeat_ms != null ? gm.repeat_ms : null;
    var label = row._kind === 'net'
      ? (row._net.endpoint + (row._net.event ? '  ' + row._net.event : '') +
         (legCount > 1 ? '  ×' + legCount : '') +
         (repeat != null ? '  ⚠ repeat +' + (repeat / 1000).toFixed(1) + 's' : '') +
         (row._net.batch ? '  [' + row._net.batch.index + '/' + row._net.batch.of + ']' : ''))
      : ((on['interaction_id'] && row.data.interaction_id) ||
         (on['page_category'] && row.data.page_category) || row._type);
    // The headline is assembled rather than templated because the fired-by chip
    // is optional, and console.log's %c substitutions are positional: a format
    // string with a placeholder and no argument prints the literal '%c'.
    var fmt = '%c' + pill.tag + '%c', args = [pillCss(colour, pill.ring), ''];
    var chip = row._kind === 'net' ? firedByChip(row._net) : null;
    if (chip) {
      fmt += '  %c' + chip.text + '%c';
      args.push(chipCss(chip.colour, chip.faint), '');
    }
    fmt += '  %c' + label + '  %c' + row._path;
    args.push('font-weight:bold', 'color:#999;font-weight:normal');
    console.groupCollapsed.apply(console, [fmt].concat(args));
    if (row._kind === 'net' && row._net) {
      var nn = row._net, nl = [];
      var nline = function (k, v) {
        if (v === '' || v == null) return;
        nl.push('  ' + pad(k, 11) + '  ' + v);
      };
      nline('request', String(nn.method || 'GET').toUpperCase() + ' ' + nn.host + nn.req_path);
      if (repeat != null) {
        nline('repeat', 'same destination and event already sent from this page ' + (repeat / 1000).toFixed(1) +
          's earlier — a second ' + (nn.event || 'event') + ', not a leg of the first');
      }
      // Directly under 'request', because on a site running two tag managers
      // this is the first thing you want to know about a hit.
      if (nn.fired_by) {
        nline('fired by', nn.fired_by +
          (nn.fired_by_how === 'tealium:via' || nn.fired_by_how === 'gtm:via'
            ? '  ·  via ' + nn.fired_by_script : '') +
          // Attributed by gtag command: name the command and the library that
          // actually dispatched the request, so 'Tealium via gtag.js' reads as
          // exactly that.
          (/:command$/.test(nn.fired_by_how || '')
            ? '  ·  ' + (nn.fired_by_command || 'gtag command') +
              (nn.fired_by_script ? ' in ' + nn.fired_by_script : '') +
              (nn.fired_by_dispatcher ? '  ·  sent by ' + nn.fired_by_dispatcher : '')
            : nn.fired_by_how === 'tealium:developer-id' && nn.fired_by_dispatcher
              ? '  ·  sent by ' + nn.fired_by_dispatcher
              : '') +
          (nn.fired_by_conflict ? '  ·  ⚠ ' + nn.fired_by_conflict
                                : nn.fired_by_basis ? '  ·  ' + nn.fired_by_basis : ''));
      }
      nline('transport', nn.transport +
        (nn.duration_ms != null ? '  · ' + nn.duration_ms + 'ms' : '') +
        (nn.status != null ? '  · HTTP ' + nn.status : '') +
        (nn.bytes_out ? '  · ' + nn.bytes_out + 'B sent' : '') +
        (nn.bytes_in ? '  · ' + nn.bytes_in + 'B back' : ''));
      nline('profile', [nn.account, nn.profile, nn.env].filter(Boolean).join(' / '));
      // The URL can route into one profile while the payload declares another —
      // normal with a server-side CDP setup, where the collect endpoint belongs to
      // the server-side profile and the payload names the web profile it came from.
      // Showing only one of them hides half of where the hit is going.
      if (nn.route && nn.route !== [nn.account, nn.profile].filter(Boolean).join(' / ')) {
        nline('routed to', nn.route + '   (from the URL path)');
      }
      nline('datasource', nn.datasource);
      nline('params', row._fields + (nn.wire_params
        ? '  (' + nn.wire_params + ' on the wire, unwrapped from ' + (nn.expanded || []).join(', ') + ')'
        : ''));
      nline('tags', nn.tags);
      if (nn.link) {
        // Built with branches rather than a lookup object: an object literal
        // evaluates every branch, so a row with a link but no pairing would have
        // thrown on nn.paired.after_ms and taken the whole console entry with it.
        var ms = nn.paired ? nn.paired.after_ms : 0;
        nline('link',
          nn.link === 'direct' ? 'sent during the utag call — certain' :
          nn.link === 'async'  ? 'sent ' + ms + 'ms after the utag call, same event name — corroborated' :
          nn.link === 'unverified' ? 'sent ' + ms + 'ms after a utag call that it does NOT corroborate — treat as unrelated' :
          nn.link);
      }
      if (nn.paired) {
        nline('from', nn.paired.type + ' at ' + nn.paired.time +
          (nn.paired.interaction_id ? '  ·  ' + nn.paired.interaction_id : ''));
      }
      if (legs && legs.length) {
        // Last, because it is the longest: one event, several requests — the
        // legs the vendor fanned it out to. Each is stored as its own row; this
        // is the one place they read as one.
        var all = [row].concat(legs);
        nline('legs', all.length + ' requests for one ' + (nn.event || 'event') + ':');
        all.forEach(function (l) {
          var ln = l._net;
          nline('', '↳ ' + pad(ln.leg || legName(ln, {}, ln.url), 34) + '  ' + pad(ln.transport || '', 11) +
            (ln.status != null ? '  HTTP ' + ln.status : '') +
            (ln.fired_by_id && ln.fired_by_id !== nn.fired_by_id ? '  ⚠ attributed to ' + ln.fired_by : ''));
        });
      }
      console.log('%c' + (row._type === 'visitor' ? 'Visitor service request'
                        : row._type === 'pixel' ? 'Vendor pixel — sent to ' + (nn.vendor || 'a third party')
                        : 'Beacon — sent to server') +
        '\n%c' + nl.join('\n'),
        'color:' + colour + ';font-weight:bold', 'color:inherit;font-family:monospace');
      if (nn.missing || nn.changed) {
        var w = [];
        (nn.missing || []).forEach(function (k) { w.push(pad('missing', 8) + '  ' + k); });
        (nn.changed || []).forEach(function (c) { w.push(pad('changed', 8) + '  ' + c); });
        console.log('%c⚠ ' + (nn.missing_total || w.length) + ' attribute' +
          ((nn.missing_total || w.length) === 1 ? '' : 's') +
          ' from the utag payload did not reach the server' +
          (nn.missing_total && nn.missing_total > (nn.missing || []).length
            ? ' (' + (nn.missing || []).length + ' of them ticked, listed below)' : '') +
          '\n%c  ' + w.join('\n  '),
          'color:#ffa726;font-weight:bold', 'color:#ffa726;font-family:monospace');
      }
    }
    var shown = {};
    groupsFor(row).forEach(function (g) {
      var inGroup = makeMatcher(g.keys);
      var present = Object.keys(row.data).filter(function (k) {
        return !shown[k] && inGroup(k) && isOn(k);
      });
      present.forEach(function (k) { shown[k] = true; });
      if (!present.length) return;
      // Three columns: NAME, VALUE, then the explanation.
      //
      // The name is never shortened — it is the string you paste into Tealium or
      // search the Network tab for, so the column simply widens to fit the
      // longest one present. The explanation is the only part that may be cut,
      // because losing the tail of "Consent Mode signal — G1 plus the …" costs
      // nothing, while losing a value or a key costs the thing you came for.
      //
      // Value before explanation is deliberate. Previously the label came first
      // and the column was as wide as the longest label in the group, so one
      // wordy entry pushed every value far enough right to wrap — the values,
      // which are the actual payload, were the part that got hurt.
      var vals = present.map(function (k) { return String(fmtValue(row.data[k])); });
      var keyW = Math.max.apply(null, present.map(function (k) { return k.length; }));
      var valW = Math.min(COL_VALUE, Math.max.apply(null, vals.map(function (v) { return v.length; })));
      var anyLabel = labelsInline() && present.some(function (k) { return !!labelFor(g, k); });
      if (anyLabel) {
        var cw = columnWidths(keyW, valW, present.map(function (k) {
          return String(labelFor(g, k) || '').length;
        }));
        valW = cw.value;
        var labW = cw.label;
        // A key so long that not even a short description fits: drop the
        // column for this group rather than print a few useless characters.
        if (labW < 12) anyLabel = false;
      }
      console.log(
        '%c' + g.name + '\n%c' + present.map(function (k, i) {
          var line = '  ' + pad(k, keyW) + '  ' + (anyLabel ? fit(vals[i], valW) : vals[i]);
          if (anyLabel) line += '  ' + clip(labelFor(g, k), labW);
          return line.replace(/\s+$/, '');
        }).join('\n'),
        'color:' + colour + ';font-weight:bold',
        'color:inherit;font-family:monospace'
      );
    });
    if (row._dom) {
      var dm = row._dom, lines = [];
      if (dm.analytics) {
        Object.keys(dm.analytics).forEach(function (k) {
          lines.push('  ' + pad(k, 16) + '  ' + fmtValue(dm.analytics[k]));
        });
      } else {
        lines.push('  (no data-analytics on the clicked element or its ancestors)');
      }
      if (dm.element) {
        lines.push('  ' + pad('· element', 16) + '  <' + dm.element.tag + '>' +
          (dm.element.classes ? '  class="' + dm.element.classes + '"' : ''));
        if (dm.element.text) lines.push('  ' + pad('· live text', 16) + '  ' + fmtValue(dm.element.text));
        if (dm.element.aria_pressed != null) {
          lines.push('  ' + pad('· aria-pressed', 16) + '  ' + dm.element.aria_pressed);
        }
      }
      if (dm.form) {
        lines.push('  ' + pad('· form', 16) + '  ' + (dm.form.method || '') + ' ' + (dm.form.action || ''));
      }
      lines.push('  ' + pad('· link', 16) + '  ' + ({
        direct:     'same click dispatch — certain',
        async:      'fired ' + dm.after_ms + 'ms later, corroborated on component_name/element_type',
        unverified: 'fired ' + dm.after_ms + 'ms later and does NOT corroborate — treat as unrelated'
      })[dm.link] || dm.link);
      console.log('%cDOM — engaged element\n%c' + lines.join('\n'),
        'color:#ab47bc;font-weight:bold', 'color:inherit;font-family:monospace');
      if (dm.mismatch) {
        console.log('%c⚠ markup disagrees with the tracked payload\n%c  ' + dm.mismatch.join('\n  '),
          'color:#ffa726;font-weight:bold', 'color:#ffa726;font-family:monospace');
      }
    }
    if (row._afterClick) {
      console.log('%c· ' + row._afterClick, 'color:#9e9e9e;font-style:italic');
    }
    // Captured, catalogued, but not ticked — the one state that used to be
    // invisible. Uncatalogued values announce themselves in the block below;
    // unticked ones simply vanished, so a row could print one parameter out of
    // thirty and still look complete. If the row is holding data back, it says so.
    var heldN = 0;
    (function () {
      var held = Object.keys(row.data).filter(function (k) { return !isOn(k); });
      heldN = held.length;
      if (!held.length) return;
      console.log('%c' + held.length + ' more captured, not ticked%c\n  ' +
        held.slice(0, 14).join(', ') + (held.length > 14 ? ', …' : '') +
        '\n  Search for them in Fields, or use its "restore defaults" link.',
        'color:#8d6e63;font-weight:bold', 'color:#777;font-family:monospace');
    })();
    if (row._empty_n) {
      console.log('%c' + row._empty_n + ' sent empty%c\n  ' + row._empty.join(', ') +
        (row._empty_n > row._empty.length ? ', …' : ''),
        'color:#616161;font-weight:bold', 'color:#666;font-family:monospace');
    }
    if (row._extra) {
      var isRaw = !Array.isArray(row._extra);
      console.log(
        '%cUncatalogued (' + row._uncat + ')\n%c' + (isRaw
          ? (function () {
              var ks = Object.keys(row._extra);
              var w = Math.max.apply(null, ks.map(function (k) { return k.length; }));
              return ks.map(function (k) {
                return '  ' + pad(k, w) + '  ' + fmtValue(row._extra[k]);
              }).join('\n');
            })()
          : '  ' + row._extra.join(', ') + '  …names only, payload too large'),
        'color:#ffa726;font-weight:bold',
        'color:inherit;font-family:monospace'
      );
    }
    // The footer reconciles the row: total, then where each parameter went.
    // Without the breakdown a reader has to assume the difference between the
    // total and the visible lines is a bug — which is exactly how the empty ones
    // were found. "on the wire" is dropped when an envelope was unwrapped, since
    // the expanded count is by definition not what travelled.
    var shownN = Object.keys(shown).length;
    var parts = [shownN + ' shown'];
    if (row._empty_n) parts.push(row._empty_n + ' empty');
    if (heldN) parts.push(heldN + ' not ticked');
    if (row._uncat) parts.push(row._uncat + ' uncatalogued');
    console.log(
      '%c' + row._time + '  ·  via ' + row._via + '  ·  ' + row._fields +
      (row._kind === 'net'
        ? (row._net && row._net.wire_params ? ' parameters' : ' parameters on the wire')
        : ' fields in payload') +
      '  ·  ' + parts.join('  ·  '),
      'color:#999;font-style:italic'
    );
    console.groupEnd();
  }
  // The single choke point for the source switches: a paused source is not
  // stored and not printed, so pausing beacons really does stop them consuming
  // the 500-row budget rather than just hiding them.
  function push(row) {
    if (!sourceOn(kindOf(row))) return false;
    if (!pillOn(pillKey(row))) return false;      // muted: not recorded, see mutedPills()
    var rows = load();
    rows.push(row);
    save(rows);
    if (row._kind === 'net' && row._net && row._net.group) printGrouped(row); else print(row);
    refreshBadge();
    return true;
  }
  // ───────────────────────────────────────────────────────────────────────────
  // Hook — handles all three call shapes:
  //   utag.track('link', data)      positional  ← what Treehouse sites use
  //   utag.track({event, data})     object form
  //   utag.link(data)
  // ───────────────────────────────────────────────────────────────────────────
  function record(fn, args) {
    try {
      var o = args[0], d = {}, type = fn;
      if (typeof o === 'string') {
        type = o;
        if (args[1] && typeof args[1] === 'object') d = args[1];
      } else if (o && typeof o === 'object') {
        if (o.data && typeof o.data === 'object') { type = o.event || fn; d = o.data; }
        else { d = o; }
      }
      var row = build(fn, type, d);
      // Marked before it is stored, and regardless of whether it is stored:
      // pausing utag events is a display and volume decision, and it must not
      // quietly disable the beacon diff, which is the whole reason to watch the
      // wire in the first place.
      markUdo(row, d);
      push(row);
    } catch (e) {
      console.log('%c[CAP] error', 'color:#e53935', e && e.message);
    }
  }
  // Our wrapper runs BEFORE the original utag call, so by the time the collect
  // tag builds its beacon the utag row already exists and `activeUdo` is set.
  // Same deterministic trick as the click correlation: anything that fires while
  // the utag call is still on the stack is linked with certainty, and only
  // genuinely asynchronous senders fall back to the time window.
  var activeUdo = null, lastUdo = null;
  function markUdo(row, d) {
    var info = { row: row, payload: d, at: new Date().getTime() };
    activeUdo = info;
    lastUdo = info;
    setTimeout(function () { if (activeUdo === info) activeUdo = null; }, 0);
  }
  var hooked = false;
  // utag.link() and utag.view() are thin wrappers that delegate to utag.track()
  // inside utag.js, so all three of our wrappers fire for a single site-level
  // call and the same event lands in the log twice, milliseconds apart, once
  // via:"link" and once via:"track". Only the outermost call is a real event;
  // the depth counter records that one and stays quiet for the delegation
  // underneath it. Sites that call utag.track('link', data) directly are
  // unaffected — that call IS the outermost one.
  var utagDepth = 0;
  function hook(u) {
    if (hooked || !u || typeof u.track !== 'function') return false;
    ['view', 'link', 'track'].forEach(function (fn) {
      var orig = u[fn];
      if (typeof orig !== 'function' || orig.__cap) return;
      var w = function () {
        if (!utagDepth) record(fn, arguments);
        utagDepth++;
        try { return orig.apply(u, arguments); }
        finally { utagDepth--; }
      };
      w.__cap = true;
      u[fn] = w;
    });
    hooked = true;
    console.log('%c[CAP] hooked utag', 'color:#66bb6a;font-weight:bold');
    return true;
  }
  var tries = 0;
  var iv = setInterval(function () {
    if (hook(window.utag) || ++tries > 4000) clearInterval(iv);
  }, 5);
  // utag.js defines utag.track and fires the first view inside one synchronous
  // script execution, so no poll can interleave. That first view is reconstructed
  // from utag_data instead and marked via:"recovered". Everything after is live.
  function recoverInitialView() {
    try {
      if (!window.utag_data) return;
      var seen = load().some(function (r) {
        return r._path === location.pathname && (r._type === 'view' || r._via === 'recovered');
      });
      if (!seen) push(build('recovered', 'view', window.utag_data));
    } catch (e) {}
  }
  // ───────────────────────────────────────────────────────────────────────────
  // NETWORK CAPTURE — what actually left the browser
  //
  // utag sends collect hits by several different means depending on version,
  // tag configuration and payload size, so all of them are wrapped:
  //   image   — new Image(); img.src = '…/i.gif?…'   (the classic, and still the
  //             most common; the whole payload is in the query string)
  //   beacon  — navigator.sendBeacon(url, body)
  //   fetch   — POST to /event with a JSON body
  //   xhr     — older transports and the visitor-service lookups
  //   form    — a hidden <form> POSTed at a target iframe. fbevents.js under
  //             Meta's SmartSetup uses this instead of fetch/XHR/beacon/image,
  //             and a cross-origin iframe navigation never surfaces in the
  //             parent page's PerformanceObserver either, so this is the only
  //             hook that sees it.
  //   perf    — a PerformanceObserver safety net that catches anything the
  //             wrappers missed: requests made before this script patched (the
  //             observer is created with buffered:true so it replays those), and
  //             images whose src was set with setAttribute, which bypasses the
  //             property setter entirely.
  // The observer also enriches rows the wrappers did record, with the transfer
  // size, duration and — where Chrome exposes it — the response status. A 4xx
  // from collect is the kind of failure nothing else in the console reports.
  // ───────────────────────────────────────────────────────────────────────────
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function absUrl(u) {
    try { return new URL(String(u), location.href).href; } catch (e) { return String(u || ''); }
  }
  function endpointFor(url) {
    var u = String(url || '');
    if (!u) return null;
    var h = '';
    try { h = new URL(u, location.href).hostname; } catch (e) {}
    if (h && NET_IGNORE.test(h)) return null;
    for (var i = 0; i < NET_ENDPOINTS.length; i++) {
      var e = NET_ENDPOINTS[i];
      if (e.host && !(h && e.host.test(h))) continue;   // host-guarded rules
      if (e.test.test(u)) return e;
    }
    return null;
  }
  // ───────────────────────────────────────────────────────────────────────────
  // PROVENANCE — which script made this request.
  //
  // The stack is read by throwing and catching, which is the only portable way
  // to get one. Frames from this userscript are not http(s) URLs (the managers
  // use extension: and blob: schemes), so the URL regex skips them for free.
  //
  // An async hop does NOT lose the attribution: the frame still names the file
  // the callback was defined in, and it is the SCRIPT that identifies a vendor,
  // not the moment it chose to fire.
  // ───────────────────────────────────────────────────────────────────────────
  // Chrome writes '    at fn (URL:line:col)', Safari and Firefox write
  // 'fn@URL:line:col'. Grabbing the whole URL-ish token and stripping the
  // trailing :line:col handles all three — and, unlike matching up to the first
  // ':digits', it survives a URL that carries a port.
  var stackScriptRe = /https?:\/\/[^\s()'"]+/g;
  function stackScripts() {
    var s = '';
    try { throw new Error(); } catch (e) { s = (e && e.stack) || ''; }
    if (!s) return [];
    var out = [], m;
    stackScriptRe.lastIndex = 0;
    while ((m = stackScriptRe.exec(s))) {
      var u = m[0].replace(/:\d+(?::\d+)?$/, '');
      if (u && out.indexOf(u) < 0) out.push(u);
      if (out.length > 24) break;          // deep stacks tell us nothing extra
    }
    return out;
  }
  // Script URL -> the id of the container that loaded it, inherited down the
  // load chain. Held in memory only: it describes THIS page, and a stale entry
  // from an earlier one would attribute a request to a script that is no longer
  // even loaded.
  var scriptOwner = {};
  // Script URL -> the Tealium tag that loaded it ('utag.84'), where that is
  // knowable, inherited down the load chain the same way the owner is. And the
  // <script> element each URL went in as, because the tag id is stamped onto
  // the element AFTER its src is set — utag.ut.loader sets src, then id — so
  // at the moment of injection it is not there yet and has to be read later.
  var scriptTag = {}, scriptEl = {};
  // A tag that is NOT bundled runs from its own file, utag.84.js, so a frame
  // in that file names the tag outright. Bundled tags run inside utag.js and
  // this finds nothing for them; the element id is what covers those.
  function tagOfFrame(u) {
    var m = /\/utag\.(\d+)\.js(\?|$)/i.exec(u || '');
    return m ? 'utag.' + m[1] : '';
  }
  function tagFor(u) {
    if (!u) return '';
    if (scriptTag[u]) return scriptTag[u];
    var el = scriptEl[u], m = el && /^utag_([A-Za-z0-9_.-]+)$/.exec(el.id || '');
    if (m) return (scriptTag[u] = 'utag.' + m[1]);
    var dom = domScriptOwner(u);
    return dom ? dom.tag : '';
  }
  function noteScript(src, el) {
    try {
      // A new script is going in, so a lookup that found nothing a moment ago
      // might find something now. Cheaper than never caching, and correct:
      // the only way the DOM gains a stamped script is through here.
      domOwnerCache = {};
      var abs = absUrl(src);
      if (!abs || abs.indexOf('http') !== 0) return;
      if (el) scriptEl[abs] = el;
      var own = containerOfUrl(abs);
      if (own) { scriptOwner[abs] = own; return; }
      var frames = stackScripts();
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        var c = containerOfUrl(f);
        var t = c ? tagOfFrame(f) : '';
        if (!c && scriptOwner[f]) { c = scriptOwner[f]; t = tagFor(f); }
        // The parent went in unwatched, but its element is in the DOM carrying
        // its tag's id. This is the hop that used to break: the Tealium tag
        // loads insight.min.js (or TikTok's events.js) through utag.ut.loader,
        // and THAT script loads the library which actually sends the hits.
        if (!c) { var dom = domScriptOwner(f); if (dom) { c = dom.container; t = dom.tag; } }
        if (c) {                                   // transitive: piggybacked libraries
          scriptOwner[abs] = c;
          if (t) scriptTag[abs] = t;
          return;
        }
      }
    } catch (e) {}
  }
  // Tealium's tag loader stamps the <script> element it injects with the tag's
  // own id — utag.ut.loader({type:'script', src:…, id:'utag_55'}) becomes
  // <script id="utag_55" src="…">. That survives in the DOM, which makes it
  // readable long after the load, and it names the TAG rather than just the
  // container: 'utag.55' is the thing you go and open in Tealium.
  //
  // Why this exists when scriptOwner already does the same job: scriptOwner is
  // learned by watching src being set as the script is injected, so it depends
  // on the wrappers being installed before the injection. This does not — it
  // reads the finished DOM — so it recovers ownership the hooks can miss.
  //
  // Only tags whose template passes an id are found. That is not every tag, so
  // this ADDS attributions and never replaces one: a miss here leaves the row
  // exactly as it was.
  var domOwnerCache = {};
  function domScriptOwner(url) {
    if (!url) return null;
    if (hasOwn(domOwnerCache, url)) return domOwnerCache[url];
    var found = null;
    try {
      var els = document.getElementsByTagName('script');
      for (var i = 0; i < els.length; i++) {
        var el = els[i], id = el.id || '';
        if (!id || el.src !== url) continue;
        var m = /^utag_([A-Za-z0-9_.-]+)$/.exec(id);
        if (m) { found = { container: 'tealium', tag: 'utag.' + m[1] }; break; }
      }
    } catch (e) {}
    domOwnerCache[url] = found;
    return found;
  }
  function shortScript(u) {
    try {
      var p = new URL(u, location.href);
      var f = p.pathname.split('/').filter(Boolean).pop() || p.pathname;
      return p.hostname + '/' + f;
    } catch (e) { return String(u || '').slice(0, 80); }
  }
  // '<container>:direct' — that container's own code is on the stack, e.g.
  //                        'tealium:direct', 'gtm:direct'.
  // '<container>:via'    — a script that container loaded is on the stack. This
  //                        is the piggyback case and the one worth hunting.
  // 'page'               — the site's own code, no container involved.
  // 'unknown'            — no usable stack, which is every PerformanceObserver
  //                        replay: those are observed after the fact, not wrapped.
  // ONE pass, nearest frame first, and the nearest match wins whichever kind it
  // is. Scanning for a container's own code across the whole stack before
  // considering the libraries it loaded would be wrong: utag.js sits at the
  // bottom of the stack for anything fired during its initialisation, so a
  // Taboola pixel with [tfa.js, utag.js] on the stack would be reported as
  // Tealium firing it directly. The immediate caller made the request.
  // Set while a request is recorded after an async hop (a Blob beacon read, a
  // gzip body decoded): the stack by then is this script's own callback and
  // names nobody, so the attribution taken BEFORE the hop is used instead.
  var heldAtt = null;
  function withAtt(att, fn) {
    var prev = heldAtt;
    heldAtt = att;
    try { return fn(); } finally { heldAtt = prev; }
  }
  function attributionFor() {
    if (heldAtt) return heldAtt;
    var frames = stackScripts(), i;
    for (i = 0; i < frames.length; i++) {
      var own = containerOfUrl(frames[i]);
      if (own) return { origin: own + ':direct', container: own, script: frames[i],
                        tag: tagOfFrame(frames[i]) || undefined };
      own = scriptOwner[frames[i]];
      if (own) return { origin: own + ':via', container: own, script: frames[i],
                        tag: tagFor(frames[i]) || undefined };
      // Nothing watched this script being injected, but the element it was
      // injected as may still be in the DOM carrying its loader's id.
      var dom = domScriptOwner(frames[i]);
      if (dom) {
        return { origin: dom.container + ':script-id', container: dom.container,
                 script: frames[i], tag: dom.tag };
      }
    }
    // Inside a utag call the stack may be entirely inline page code, but we know
    // where we are: the wrapper set activeUdo before calling through.
    if (activeUdo) return { origin: 'tealium:direct', container: 'tealium', script: '' };
    if (frames.length) return { origin: 'page', container: '', script: frames[0] };
    return { origin: 'unknown', container: '', script: '' };
  }
  // ───────────────────────────────────────────────────────────────────────────
  // GTAG COMMANDS — who asked gtag.js to send this.
  //
  // gtag('event', …) is nothing but dataLayer.push(arguments). The CALLER is on
  // the stack at that moment — utag.45.js, gtm.js, or inline page code. The
  // network request happens later, when gtag.js drains its queue on its own
  // tick, and by then the caller is gone: the only frame is gtag.js itself. So
  // attributing Google hits from the request's stack can never be right on a
  // page where more than one thing talks to gtag, and one gtag.js instance
  // serves everyone. This records each command WITH its caller, and firedBy()
  // joins a Google hit back to the command that caused it by content: the
  // AW-/G- id, the conversion label, the transaction id, the event name, within
  // a short window. The stack-based owner stays as the fallback, so nothing is
  // lost when no command matches — only precision is gained when one does.
  //
  // dataLayer.push is wrapped through an accessor so the wrap survives gtag.js
  // and gtm.js each installing their own push: their function is captured as
  // the inner call instead of replacing ours.
  // ───────────────────────────────────────────────────────────────────────────
  var GTAG_CMD_MAX = 200;
  var GTAG_CMD_WINDOW_MS = 3000;
  var gtagCmds = [], gtagSeq = 0;
  function noteGtagCommand(a) {
    try {
      if (!a || typeof a !== 'object' || typeof a[0] !== 'string') return;
      if (!/^(event|config|consent|set|js)$/.test(a[0])) return;
      var p = (a[2] && typeof a[2] === 'object') ? a[2] : {};
      var targets = a[0] === 'config' ? [a[1]] : [].concat(p.send_to || []);
      var cmd = { at: Date.now(), seq: ++gtagSeq, cmd: a[0], name: String(a[1] || ''), by: attributionFor(),
                  ids: [], labels: [], tx: String(p.transaction_id || '') };
      targets.forEach(function (t) {
        var parts = String(t || '').split('/');
        var id = parts[0].replace(/^(AW|G|DC|GT|MC)-/i, '');
        if (id) cmd.ids.push(id);
        if (parts[1]) cmd.labels.push(parts[1]);
      });
      gtagCmds.push(cmd);
      if (gtagCmds.length > GTAG_CMD_MAX) gtagCmds.shift();
    } catch (e) {}
  }
  // gtm.js and utag.js both install their own dataLayer.push by reading the
  // current one first and calling it from inside theirs. Through the accessor
  // the one they read is OUR wrapper, so a naive `real = fn` closes the loop:
  // wrapped -> theirs -> wrapped -> … until the stack blows. Keep the chain
  // instead — every push ever assigned, oldest first — and on re-entry call the
  // link BELOW the one we are already inside, which is exactly the function
  // that caller captured. The chain bottoms out at the array's native push, so
  // the recursion always terminates.
  function wrapDataLayerPush(arr) {
    try {
      if (!arr || typeof arr.push !== 'function' || arr.push.__cap) return;
      var chain = [arr.push];
      var depth = 0;
      var wrapped = function () {
        var idx = chain.length - 1 - depth;
        if (idx < 0) idx = 0;
        var target = chain[idx];
        depth++;
        try {
          // Only the outermost entry is a real push by the caller; the nested
          // ones are the same values travelling back down the chain.
          if (depth === 1) {
            for (var i = 0; i < arguments.length; i++) noteGtagCommand(arguments[i]);
          }
          return target.apply(this, arguments);
        } finally { depth--; }
      };
      wrapped.__cap = true;
      Object.defineProperty(arr, 'push', {
        configurable: true, enumerable: false,
        get: function () { return wrapped; },
        set: function (fn) { if (typeof fn === 'function' && !fn.__cap) chain.push(fn); }
      });
    } catch (e) {}
  }
  function installGtagCommandHook() {
    try {
      var dl = window.dataLayer;
      if (!Array.isArray(dl)) { dl = []; }
      wrapDataLayerPush(dl);
      // Wrap whatever is assigned to window.dataLayer later as well — a site
      // that does window.dataLayer = window.dataLayer || [] keeps ours, but one
      // that assigns a fresh array would otherwise slip past.
      Object.defineProperty(window, 'dataLayer', {
        configurable: true, enumerable: true,
        get: function () { return dl; },
        set: function (v) { dl = v; if (Array.isArray(v)) wrapDataLayerPush(v); }
      });
    } catch (e) {}
  }
  // The AW-/G- id a Google hit belongs to: the path segment on the classic
  // endpoints (/viewthroughconversion/696807489/, /rmkt/collect/696807489/),
  // 'tid' on the newer ones (tid=AW-696807489, tid=G-XXXX).
  function googleHitId(d, url) {
    var m = /\/(?:pagead\/(?:1p-)?(?:viewthrough)?conversion|rmkt\/collect|user-list)\/(?:AW-)?(\d+)/i.exec(String(url || ''));
    if (m) return m[1];
    var t = d && d.tid; if (Array.isArray(t)) t = t[0];
    return t ? String(t).replace(/^(AW|G|DC|GT|MC)-/i, '') : '';
  }
  function gtagCommandFor(d, url) {
    if (!gtagCmds.length) return null;
    var id = googleHitId(d, url);
    if (!id) return null;
    var label = d && d.label; if (Array.isArray(label)) label = label[0];
    var oid = d && d.oid; if (Array.isArray(oid)) oid = oid[0];
    var en = d && d.en; if (Array.isArray(en)) en = en[0];
    var now = Date.now(), i, pass, c;
    // Two passes, most recent command first. Pass 0 is strict about the kind
    // of command: en=gtag.config only matches a 'config', a named event only an
    // 'event' with that name — otherwise a config ping and the page_view pushed
    // 20 ms later both land on the page_view command and merge into one group.
    // Pass 1 relaxes the name only where the label already pins the command
    // (a conversion Google renames on the wire) or the hit names no event.
    for (pass = 0; pass < 2; pass++) {
      for (i = gtagCmds.length - 1; i >= 0; i--) {
        c = gtagCmds[i];
        if (now - c.at > GTAG_CMD_WINDOW_MS) break;
        if (c.ids.indexOf(id) < 0) continue;
        if (label) {
          // A labelled hit is a conversion: only a command carrying that label.
          if (c.labels.indexOf(String(label)) < 0) continue;
          if (oid && c.tx && String(oid) !== c.tx) continue;
        } else if (c.labels.length) {
          // An unlabelled hit (config ping, remarketing page_view) never comes
          // from a conversion command.
          continue;
        }
        if (pass === 0) {
          if (String(en) === 'gtag.config') { if (c.cmd !== 'config') continue; }
          else if (en) { if (c.cmd !== 'event' || c.name !== String(en)) continue; }
          else if (label) { if (c.cmd !== 'event') continue; }
        } else {
          // Relaxed pass only for hits the label already pins (a conversion
          // whose wire name differs from the command's) or hits with no event
          // name at all. A named, unlabelled event that matched no command —
          // Google's own form_start / form_submit — must stay unmatched.
          if (!label && en) continue;
        }
        return c;
      }
    }
    return null;
  }
  // What the PAYLOAD says fired it, independent of the stack. Returns '' when
  // the hit carries no such marker, which is most of them.
  function declaredContainer(d, endpoint) {
    if (!d) return '';
    for (var i = 0; i < CONTAINER_DECLARED.length; i++) {
      var rule = CONTAINER_DECLARED[i];
      if (rule.only && rule.only.indexOf(endpoint) < 0) continue;
      var v = d[rule.param];
      if (Array.isArray(v)) v = v[0];
      if (v === undefined || v === null || v === '') continue;
      v = String(v);
      if (rule.tealium && rule.tealium.test(v)) return 'tealium';
      if (rule.gtm && rule.gtm.test(v)) return 'gtm';
    }
    // A Tealium collect beacon names its own account; nothing else does.
    if (d.tealium_account || d['ut.account']) return 'tealium';
    return '';
  }
  // The two sources combined. 'confirmed' means the stack and the payload agree,
  // which is as certain as this gets. 'conflict' means they do not — reported
  // rather than resolved, because silently preferring one would hide exactly the
  // situation worth knowing about.
  function firedBy(d, endpoint, url) {
    var att = attributionFor();
    var declared = declaredContainer(d, endpoint);
    // The GTM diagnostics ping is GTM talking about itself.
    if (!att.container && endpoint === 'gtm') att = { origin: 'gtm:direct', container: 'gtm', script: '' };
    // Google Ads / GA4: the request is made by gtag.js, so the stack names the
    // library, not the caller. The gtag command that caused the hit knows who
    // called — prefer it, and report the stack's script as the dispatcher.
    var cmd = null, byDevId = false;
    if (endpoint === 'gads' || endpoint === 'ga4') cmd = gtagCommandFor(d, url);
    // No command matched (a PerformanceObserver replay outside the window, or a
    // hit created by the RESPONSE of an earlier hit — the viewthroughconversion
    // script writes the 1p-user-list images). If the payload carries Tealium's
    // developer id and the stack only names a Google library (gtag.js,
    // gtag/destination, the doubleclick script), the library is the dispatcher,
    // not the author: take the developer id.
    if (!cmd && endpoint === 'gads' && declared === 'tealium' &&
        att.container !== 'tealium' &&
        (!att.script || /googletagmanager\.com|doubleclick\.net|googleadservices\.com|googlesyndication\.com|google\.(com|[a-z]{2})\//i.test(att.script))) {
      byDevId = true;
      att = { origin: 'tealium:developer-id', container: 'tealium', script: '',
              dispatcher: att.script ? shortScript(att.script) : '' };
    }
    if (cmd && cmd.by && cmd.by.container) {
      att = { origin: cmd.by.container + ':command', container: cmd.by.container,
              script: cmd.by.script || att.script, dispatcher: att.script ? shortScript(att.script) : '' };
    } else if (cmd && cmd.by && cmd.by.origin === 'page') {
      att = { origin: 'page', container: '', script: cmd.by.script || att.script,
              dispatcher: att.script ? shortScript(att.script) : '' };
    }
    var id = att.container || declared;
    var out = {
      container: id,
      name: id ? (containerById(id) || {}).name || id : (att.origin === 'page' ? 'page code' : 'unknown'),
      how: att.origin,
      script: att.script ? shortScript(att.script) : '',
      declared: declared
    };
    if (att.dispatcher) out.dispatcher = att.dispatcher;
    if (att.tag) out.tag = att.tag;
    if (cmd) { out.command = cmd.cmd + (cmd.name ? ' ' + cmd.name : ''); out.cmd_seq = cmd.seq; }
    // Full URL of the frame that made the request, for the fan-out grouping:
    // the 1p-user-list images are written by the viewthroughconversion script,
    // whose URL carries the parent event's random=.
    out.stack_url = (attributionFor().script) || '';
    if (id && declared && att.container && declared !== att.container) {
      out.conflict = 'stack says ' + att.container + ', payload says ' + declared;
      out.basis = 'stack and payload DISAGREE';
    } else if (declared && att.container && att.container === declared) {
      out.confirmed = true;
      out.basis = 'stack and payload agree';
    } else if (att.container && /:command$/.test(att.origin)) {
      out.basis = 'from the gtag command that caused it';
    } else if (byDevId) {
      out.basis = 'Tealium developer id in the payload; stack named only the Google library';
    } else if (att.container && /:script-id$/.test(att.origin)) {
      out.basis = 'the script was injected as ' + (att.tag || 'a container tag');
    } else if (att.container && att.tag) {
      out.basis = 'from the call stack — loaded by ' + att.tag;
    } else if (att.container) {
      out.basis = 'from the call stack';
    } else if (declared) {
      // No usable stack — every PerformanceObserver replay, and any request the
      // wrappers saw without frames. The vendor naming its own source is still
      // good evidence, but it is weaker, and the row should not imply otherwise.
      out.basis = 'named in the payload';
    }
    return out;
  }
  // ───────────────────────────────────────────────────────────────────────────
  // FAN-OUT GROUPS — one event, several requests.
  //
  // One gtag('event','page_view') to a Google Ads destination leaves the browser
  // as five or six requests: rmkt/collect, ccm/collect (twice, apvc=1/0) plus its
  // ad.doubleclick.net/ccm/s/collect companion, the viewthroughconversion ping,
  // and the two 1p-user-list images (google.com, google.nl) that the ping's
  // RESPONSE script writes. Read as rows they look like six page views. They
  // are one event; the fan-out is Google's transport.
  //
  // No single URL parameter identifies the event: rcb is a per-page counter,
  // random/fst is per event but absent on ccm/collect and re-rolled on the
  // 1p-user-list children. So the group key is anchored on the thing that IS
  // one-per-event — the gtag command (cmd_seq from firedBy) — and the legs that
  // never match a command are joined through their parent:
  //   1p-user-list  → the dispatching viewthroughconversion script's random=
  //   ccm/s/collect → the latest ccm/collect with the same auid, ≤1.5 s
  //   anything else → same destination id + event name, ≤1.5 s
  // A genuine second page_view is a new command and stays a separate group,
  // which a plain time-window dedup would wrongly swallow.
  //
  // Every request is still stored as its own row — a missing leg is itself a
  // finding. The grouping is metadata (_net.group, _net.leg, _net.leg_n) and
  // the console collapses a group to one line after a short debounce. The
  // same machinery covers Meta's image+POST pair, Awin's read.img+sread.php
  // pair and UET — see GROUP_RULES for the per-vendor handles.
  // ───────────────────────────────────────────────────────────────────────────
  var GROUP_WINDOW_MS = 1500;
  var GROUP_PRINT_DEBOUNCE_MS = 700;
  // A NEW group for the same destination + event on the same page within this
  // long is a repeat — a double utag.view, a re-fire after consent, an SPA
  // navigation that didn't change the path. Legitimate or not, it is the thing
  // a dedup could hide, so it is flagged on the headline rather than merged.
  var GROUP_REPEAT_MS = 10000;
  var groupLastByIdEventPath = {};
  // Per endpoint: how to read the destination id and the event name off a hit,
  // and which parameters are stable HANDLES shared by every leg of one event.
  // A handle is exact — two hits with the same handle are one event, full stop.
  // The id+event time window is the fallback when no handle is present.
  //   gads   random/fst is stamped once per event (absent on ccm/collect, re-rolled
  //          on the 1p-user-list children, which join via their parent script);
  //          auid ties the ccm/s/collect companion to its ccm/collect.
  //   fb/tr  eid is Meta's event id, the same on the image GET and the form POST
  //          fbevents.js sends for one event (and what CAPI dedupes against).
  //   awin   the order reference: read.img and sread.php both carry it.
  //   uet    mid is UET's message id, one per hit; pageLoad and custom events
  //          have different mids and stay apart.
  //   rp.gif Reddit sends one image per rdt('track'); id+event+window only.
  // Addrevenue is deliberately NOT here: its lookups, heartbeat and /t are
  // different requests with different meanings, and seeing each one is the
  // point of cataloguing them.
  var GROUP_RULES = {
    'gads':  { id: function (d, url) { return googleHitId(d, url); },
               event: ['en'], handles: ['random'], link: ['auid'] },
    'fb/tr': { id: function (d) { return pick(d, 'id'); },
               event: ['ev'], handles: ['eid'] },
    'awin':  { id: function (d) { return pick(d, 'merchant'); },
               event: ['tt'], handles: ['ref'] },
    'uet':   { id: function (d) { return pick(d, 'ti'); },
               event: ['evt', 'ea'], handles: ['mid'] },
    'rp.gif':{ id: function (d) { return pick(d, 'id'); },
               event: ['event'], handles: [] }
  };
  var groupByHandle = {}, groupByLink = {}, groupByIdEvent = {}, groupSize = {};
  var groupMeta = {};                            // group → { id, event, container, at }
  function pick(d, k) {
    var v = d && d[k];
    return Array.isArray(v) ? String(v[0]) : (v == null ? '' : String(v));
  }
  function groupKeyFor(nn, d, url, fb) {
    var rule = GROUP_RULES[nn.endpoint];
    if (!rule) return '';
    var q = {}; try { q = parseQuery(new URL(url).search); } catch (e) {}
    var dd = {}; Object.keys(q).forEach(function (k) { dd[k] = q[k]; });
    Object.keys(d || {}).forEach(function (k) { dd[k] = d[k]; });
    var ep = nn.endpoint, id = rule.id(dd, url) || '', now = Date.now(), g = '';
    var en = rule.event.map(function (k) { return pick(dd, k); }).filter(Boolean).join('/');
    var handles = rule.handles.map(function (k) { var v = pick(dd, k); return v ? ep + ':' + k + ':' + (id ? id + ':' : '') + v : ''; }).filter(Boolean);
    var links = (rule.link || []).map(function (k) { var v = pick(dd, k); return v ? ep + ':' + k + ':' + v : ''; }).filter(Boolean);
    // 1. The gtag command that caused it (Google only).
    if (fb && fb.cmd_seq) g = 'cmd:' + fb.cmd_seq;
    // 2. A child of an earlier leg: the dispatching script carries the parent's
    //    handle (Google's viewthroughconversion script → 1p-user-list images).
    if (!g && fb && fb.stack_url && ep === 'gads') {
      var pm = /[?&]random=(\d+)/.exec(fb.stack_url), pid = googleHitId({}, fb.stack_url) || id;
      if (pm && groupByHandle['gads:random:' + pid + ':' + pm[1]]) g = groupByHandle['gads:random:' + pid + ':' + pm[1]];
    }
    // 3. A handle already seen on a sibling leg.
    for (var h = 0; !g && h < handles.length; h++) if (groupByHandle[handles[h]]) g = groupByHandle[handles[h]];
    // 4. A weaker link (auid) inside the window — for legs with no id and no event.
    for (var l = 0; !g && l < links.length; l++) {
      if (groupByLink[links[l]] && now - groupByLink[links[l]].at <= GROUP_WINDOW_MS) g = groupByLink[links[l]].group;
    }
    // 5. Same destination + event name inside the window.
    if (!g && id && en && groupByIdEvent[ep + ':' + id + ':' + en] && now - groupByIdEvent[ep + ':' + id + ':' + en].at <= GROUP_WINDOW_MS) {
      g = groupByIdEvent[ep + ':' + id + ':' + en].group;
    }
    var fresh = false;
    if (!g) { g = 'hit:' + now.toString(36) + ':' + Math.random().toString(36).slice(2, 6); fresh = true; }
    if (!groupMeta[g]) fresh = true;
    // Repeat detection: a fresh group for an id+event this page already sent.
    if (fresh && id && en) {
      var rk = ep + ':' + id + ':' + en + ':' + location.pathname, prev = groupLastByIdEventPath[rk];
      groupLastByIdEventPath[rk] = { group: g, at: now };
      if (prev && prev.group !== g && now - prev.at <= GROUP_REPEAT_MS) {
        groupMeta[g] = { id: id, event: en, at: now, repeat_ms: now - prev.at };
      }
    }
    // Remember every handle this leg offers, so later legs can find the group.
    handles.forEach(function (k) { groupByHandle[k] = g; });
    links.forEach(function (k) { groupByLink[k] = { group: g, at: now }; });
    if (id && en) groupByIdEvent[ep + ':' + id + ':' + en] = { group: g, at: now };
    if (!groupMeta[g]) groupMeta[g] = { id: id, event: en, at: now };
    else if (!groupMeta[g].event && en) groupMeta[g].event = en;
    return g;
  }
  // 'google.nl/1p-user-list', 'ccm/collect apvc=1', 'viewthroughconversion' —
  // enough to tell the legs apart on one line, nothing more.
  function legName(nn, d, url) {
    var host = nn.host || '', path = nn.req_path || '', q = {};
    try { q = parseQuery(new URL(url).search); } catch (e) {}
    var segs = path.split('/').filter(function (x) { return x && !/^\d{6,}$/.test(x) && !/^AW-/.test(x); });
    var name = segs.slice(-2).join('/') || host;
    if (nn.endpoint === 'gads') {
      if (/^pagead\//.test(name)) name = segs.slice(-1)[0];
      if (/google\.(?!com$)[a-z.]+$/.test(host)) name = host.replace(/^www\./, '') + '/' + segs.slice(-1)[0];
      if (host === 'ad.doubleclick.net') name = 'doubleclick/' + name;
      if (q.apvc !== undefined) name += ' apvc=' + q.apvc;
    } else {
      // Meta: tr (image GET) vs tr POST; Awin: read.img vs sread.php; UET: action vs actionp.
      var words = segs.filter(function (x) { return !/^\d+$/.test(x); });
      name = words.slice(-1)[0] || host;
      var m = String(nn.method || 'GET').toUpperCase();
      if (m !== 'GET') name += ' ' + m;
      if (nn.transport && nn.transport !== 'image' && nn.transport !== 'fetch') name += ' (' + nn.transport + ')';
    }
    return name;
  }

  // Console: a fan-out group prints once, after the legs have had time to
  // arrive; a leg that comes later than that prints as a short indented line.
  var pendingGroups = {};
  function printGroupNow(g) {
    var pg = pendingGroups[g]; if (!pg) return;
    delete pendingGroups[g];
    if (pg.timer) clearTimeout(pg.timer);
    print(pg.head, pg.legs);
  }
  function printGrouped(row) {
    var g = row._net.group;
    if (pendingGroups[g]) {
      pendingGroups[g].legs.push(row);
      return;
    }
    if (groupSize[g] > 1) {
      // The group already printed: this is a straggler.
      console.log('%c    ↳ ' + legName(row._net, {}, row._net.url) + '%c  ' + row._net.transport +
        (row._net.status != null ? '  · HTTP ' + row._net.status : '') + '  · late leg of ' + (groupMeta[g] && groupMeta[g].event || 'event'),
        'color:#777', 'color:#666;font-family:monospace');
      return;
    }
    pendingGroups[g] = { head: row, legs: [], timer: setTimeout(function () { printGroupNow(g); }, GROUP_PRINT_DEBOUNCE_MS) };
  }
  // ───────────────────────────────────────────────────────────────────────────
  // DISCOVERY REGISTRY
  // ───────────────────────────────────────────────────────────────────────────
  function baseDomain(h) {
    h = String(h || '').toLowerCase().replace(/\.$/, '');
    var p = h.split('.');
    if (p.length <= 2) return h;
    return p.slice(DISC_TWO_LEVEL.test(h) ? -3 : -2).join('.');
  }
  function isThirdParty(h) {
    if (!h) return false;
    var mine = baseDomain(location.hostname);
    return !!mine && baseDomain(h) !== mine;
  }
  // /log/1234/trc and /log/5678/trc are one endpoint, not two. Anything that
  // looks like an id is collapsed so the registry lists ENDPOINTS, not hits.
  function pathTemplate(p) {
    return String(p || '/').split('/').map(function (seg) {
      if (!seg) return seg;
      if (/^\d+$/.test(seg)) return '*';
      if (/^[0-9a-f]{8,}$/i.test(seg)) return '*';
      if (/\d{4,}/.test(seg)) return '*';
      if (seg.length > 24) return '*';
      return seg;
    }).join('/');
  }
  // Why this request looks like tracking. Empty means it does not, and nothing
  // is recorded. Returning the REASONS rather than a boolean is deliberate: the
  // registry shows them, so a false positive is diagnosable instead of magic.
  function trackingWhy(abs, path, q, method, body, transport, origin) {
    var why = [];
    if (transport === 'beacon') why.push('sendBeacon');
    if (origin.indexOf('tealium') === 0) why.push('fired by Tealium');
    if ((method || 'GET').toUpperCase() === 'POST' && body) why.push('POST body');
    if (DISC_PATH_HINT.test(path)) why.push('tracking path');
    if (DISC_GIF.test(abs)) why.push('pixel-shaped');
    var names = Object.keys(q || {});
    for (var i = 0; i < names.length; i++) {
      var k = names[i];
      if (DISC_ID_PARAM.test(k)) { why.push('identity parameter'); break; }
    }
    for (var j = 0; j < names.length; j++) {
      var v = q[names[j]];
      v = Array.isArray(v) ? v[0] : v;
      if (typeof v === 'string' && v.length > 12 && /^https?:/i.test(v)) {
        why.push('page URL in query'); break;
      }
      if (DISC_URL_PARAM.test(names[j]) && typeof v === 'string' && v.indexOf(location.hostname) >= 0) {
        why.push('page URL in query'); break;
      }
    }
    return why;
  }
  var discMap = null, discDirty = false, discTimer = null;
  function discAll() {
    if (!discMap) { var m = ls(DISC_KEY, {}); discMap = (m && typeof m === 'object' && !Array.isArray(m)) ? m : {}; }
    return discMap;
  }
  // Debounced: an unknown endpoint hit in a tight loop must not cost a JSON
  // round-trip through localStorage per request.
  function discFlush() {
    if (!discDirty) return;
    discDirty = false;
    try {
      var m = discAll(), keys = Object.keys(m);
      if (keys.length > DISC_MAX) {
        keys.sort(function (a, b) { return (m[a].last_ms || 0) - (m[b].last_ms || 0); })
            .slice(0, keys.length - DISC_MAX)
            .forEach(function (k) { delete m[k]; });
      }
      lsSet(DISC_KEY, m);
    } catch (e) {}
  }
  function discSchedule() {
    discDirty = true;
    if (discTimer) return;
    discTimer = setTimeout(function () { discTimer = null; discFlush(); }, DISC_FLUSH_MS);
  }
  function discConsider(abs, method, body, transport) {
    var host = '', path = abs;
    try { var U = new URL(abs, location.href); host = U.hostname; path = U.pathname; } catch (e) { return; }
    if (!host || !isThirdParty(host)) return;
    if (NET_IGNORE.test(host)) return;
    if (discIgnored(host, path)) return;
    if (DISC_ASSET.test(abs)) return;
    var q = {};
    try { q = parseQuery((new URL(abs, location.href)).search); } catch (e) {}
    // A POST endpoint carries its parameters in the BODY, so reading only the
    // query string reports it as having none — which is what a live capture of
    // ingest.promptwatch.com/event showed: seven hits, params []. Useless for
    // working out what a vendor is collecting. Body names are merged in here;
    // values are deliberately not, because an unknown endpoint's body is exactly
    // where personal data would be and the registry is not a capture store.
    try {
      (paramsFromBody(body) || []).forEach(function (b) {
        if (b) Object.keys(b).forEach(function (k) { if (!hasOwn(q, k)) q[k] = ''; });
      });
    } catch (e) {}
    var att = attributionFor();
    var why = trackingWhy(abs, path, q, method, body, transport, att.origin);
    // A content image needs a reason beyond being an image; without one it is a
    // photo, not a beacon.
    if (!why.length) return;
    if (DISC_IMAGE.test(abs) && why.length === 1 && why[0] === 'pixel-shaped') return;
    // Deduped only once it is known to be a real candidate. netSeen is a 200-slot
    // window shared with the beacon path, so running every asset request through
    // it would let a burst of images evict a beacon's entry inside the 3s window
    // and log that beacon twice — discovery must not corrupt the capture it sits
    // next to.
    if (netDupe(abs, bodyToText(body))) return;
    var tmpl = pathTemplate(path);
    var key = host + '|' + tmpl;
    var m = discAll(), e = m[key], now = new Date();
    var first = !e;
    if (first) {
      e = m[key] = {
        host: host, path: tmpl, count: 0,
        first_seen: now.toISOString().slice(11, 23), last_seen: '',
        origin: att.origin, script: att.script ? shortScript(att.script) : '',
        tag: att.tag || '',
        transports: {}, methods: {}, params: [], why: [], pages: [], sample: ''
      };
    }
    e.count++;
    e.last_seen = now.toISOString().slice(11, 23);
    e.last_ms = now.getTime();
    e.transports[transport] = (e.transports[transport] || 0) + 1;
    var mm = (method || 'GET').toUpperCase();
    e.methods[mm] = (e.methods[mm] || 0) + 1;
    if (!e.sample) e.sample = String(abs).slice(0, 500);
    // An endpoint first seen from a vendor library but later fired directly by
    // utag (or the other way round) is worth knowing about, so attribution is
    // upgraded rather than frozen at whatever the first sighting happened to be.
    if (att.origin.indexOf('tealium') === 0 && e.origin.indexOf('tealium') !== 0) {
      e.origin = att.origin;
      e.script = att.script ? shortScript(att.script) : '';
      e.tag = att.tag || '';
    }
    why.forEach(function (w) { if (e.why.indexOf(w) < 0) e.why.push(w); });
    if (e.pages.indexOf(location.pathname) < 0 && e.pages.length < 5) e.pages.push(location.pathname);
    Object.keys(q).forEach(function (k) {
      if (e.params.length < DISC_MAX_PARAMS && e.params.indexOf(k) < 0) e.params.push(k);
    });
    discSchedule();
    if (first) {
      console.log('%c[CAP] new endpoint%c  ' + host + tmpl + '%c\n' +
        '        ' + (e.origin === 'tealium:direct' ? 'fired by Tealium directly'
                    : /^tealium:(via|script-id)$/.test(e.origin)
                      ? 'fired by ' + e.script + ' (loaded by ' + (e.tag || 'Tealium') + ')'
                    : e.origin === 'page'           ? 'fired by page code — ' + e.script
                    : 'origin unknown (seen after the fact)') +
        '  ·  ' + why.join(', '),
        'background:#8d6e63;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold',
        'color:#ddd;font-weight:bold', 'color:#999');
    }
  }
  // Repeated parameters are kept as an array rather than overwritten: that is how
  // a UDO array arrives on the wire, and collapsing it would fake a mismatch
  // against the utag payload.
  function parseQuery(qs) {
    var out = {};
    if (!qs) return out;
    String(qs).replace(/^[?&]/, '').split('&').forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('=');
      var k = i < 0 ? pair : pair.slice(0, i);
      var v = i < 0 ? '' : pair.slice(i + 1);
      try { k = decodeURIComponent(k.replace(/\+/g, ' ')); } catch (e) {}
      try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) {}
      if (!k) return;
      if (hasOwn(out, k)) out[k] = [].concat(out[k], v);
      else out[k] = v;
    });
    return out;
  }
  // JSON bodies are flattened to dot notation so they land on the same catalogue
  // keys as the query-string form: {"odp":{"city":"Utrecht"}} -> 'odp.city'.
  function flatten(v, prefix, out, depth) {
    out = out || {};
    if (v == null) return out;
    if (typeof v !== 'object' || Array.isArray(v)) {
      if (prefix) out[prefix] = v;
      return out;
    }
    Object.keys(v).forEach(function (k) {
      var key = prefix ? prefix + '.' + k : k;
      var val = v[k];
      if (val && typeof val === 'object' && !Array.isArray(val) && (depth || 0) < 4) {
        flatten(val, key, out, (depth || 0) + 1);
      } else out[key] = val;
    });
    return out;
  }
  // Collect POSTs one event as {…} or {data:{…}}, and batches as
  // {data:{events:[…]}} or a bare array. A batch becomes one row per event.
  function eventsFromJSON(j) {
    var list = [];
    // A batch envelope states the account, profile and datasource once for the
    // whole request. Those are inherited by each event rather than left behind,
    // otherwise every batched row would look like it came from nowhere.
    function one(o, inherited) {
      if (!o || typeof o !== 'object') return;
      var d = {};
      Object.keys(inherited || {}).forEach(function (k) { d[k] = inherited[k]; });
      // Snapchat's batch: {ctx:{…}, req:[…], u_scsid}. Each req item is one of
      // {t:{…}} (a pixel event), {pc|md|log|i:{…}} (see the Snapchat catalogue
      // group), plus 'del', its queueing delay. The event's own fields are
      // hoisted out of 't' so the event name lands on 'ev', where a tag-side
      // search for it would look; the other kinds keep their prefix, because
      // that prefix is the only thing that says what kind of item the row is.
      // An empty req is left on the row so a batch with nothing in it is still
      // seen to have been sent.
      if (Array.isArray(o.req) && o.ctx && typeof o.ctx === 'object' && o.req.length) {
        var envS = {};
        Object.keys(d).forEach(function (k) { envS[k] = d[k]; });
        Object.keys(o).forEach(function (k) { if (k !== 'req') envS[k] = o[k]; });
        o.req.forEach(function (it) {
          if (!it || typeof it !== 'object' || Array.isArray(it)) return;
          var r = {};
          Object.keys(envS).forEach(function (k) { r[k] = envS[k]; });
          Object.keys(it).forEach(function (k) {
            if (k === 't' && it.t && typeof it.t === 'object' && !Array.isArray(it.t)) {
              Object.keys(it.t).forEach(function (tk) { r[tk] = it.t[tk]; });
            } else r[k] = it[k];
          });
          list.push(flatten(r, '', {}, 0));
        });
        return;
      }
      // A vendor envelope that batches its events in a TOP-LEVEL 'events' array.
      // OpenAI's pixel posts {obref, oppref, events:[…], user:{…}} and would
      // otherwise land as a single row whose 'events' key holds the whole array
      // as one value — every event name, id and amount inside it invisible to
      // the picker, the filters and the exports alike.
      //
      // Guarded on there being no 'data' envelope so the Tealium shape below,
      // {data:{events:[…]}}, keeps its own handling. Each event is merged ONTO
      // the envelope and flattened with its own 'data' left nested, deliberately:
      // an OpenAI event carries both a 'type' (page_viewed) and a 'data.type'
      // (contents) and hoisting would let the second overwrite the first.
      if (Array.isArray(o.events) && o.events.length &&
          !(o.data && typeof o.data === 'object')) {
        var env0 = {};
        Object.keys(d).forEach(function (k) { env0[k] = d[k]; });
        Object.keys(o).forEach(function (k) { if (k !== 'events') env0[k] = o[k]; });
        o.events.forEach(function (ev) {
          if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return;
          var r = {};
          Object.keys(env0).forEach(function (k) { r[k] = env0[k]; });
          Object.keys(ev).forEach(function (k) { r[k] = ev[k]; });
          list.push(flatten(r, '', {}, 0));
        });
        return;
      }
      if (o.data && typeof o.data === 'object') {
        var env = {};
        Object.keys(d).forEach(function (k) { env[k] = d[k]; });
        Object.keys(o).forEach(function (k) { if (k !== 'data') env[k] = o[k]; });
        Object.keys(o.data).forEach(function (k) { if (k !== 'events') env[k] = o.data[k]; });
        if (Array.isArray(o.data.events)) {
          o.data.events.forEach(function (ev) { one(ev, env); });
          return;
        }
        d = env;
      } else {
        Object.keys(o).forEach(function (k) { d[k] = o[k]; });
      }
      list.push(flatten(d, '', {}, 0));
    }
    if (Array.isArray(j)) j.forEach(function (o) { one(o, null); });
    else one(j, null);
    return list;
  }
  // What a Snapchat batch item is, when it is not an event: the row has no
  // 'ev', and its key prefix is the only thing that says.
  function snapItemName(d) {
    var kinds = { 'pc.': '(auto advanced matching)', 'md.': '(page metadata)',
                  'log.': '(SDK error)', 'i.': '(IPv6 ping)' };
    for (var k in d) {
      for (var p in kinds) if (k.indexOf(p) === 0) return kinds[p];
    }
    return '';
  }
  // TikTok's /pixel/inter and /pixel/perf reports, named by action_event. The
  // codes are the SDK's own: twt is its time-window tracker, which reports
  // clicks, scrolls and time on page every 10 seconds while the visitor is
  // active, and pl the same totals once more on leaving. The rest are timing
  // marks. An unknown code is shown as it came.
  function tiktokPageReport(d) {
    var names = {
      twt: 'engagement (10s window)', pl: 'page leave',
      fcp: 'first contentful paint', lcp: 'largest contentful paint',
      fid: 'first input delay', ttfb: 'time to first byte',
      lf: 'load finished', tti: 'time to interactive'
    };
    var v = d['auto_collected_properties.action_event'];
    if (Array.isArray(v)) v = v[0];
    if (v) return hasOwn(names, v) ? names[v] : String(v);
    return d.action ? String(d.action) : '';
  }
  // LinkedIn's website-actions body. The URL's fmt says how it was packed:
  //   g  JSON, gzipped, then base64   b  JSON, base64   a  plain JSON
  // Plain JSON needs nothing, and is returned as null like anything this does
  // not recognise. b decodes in place. g needs DecompressionStream, which is
  // asynchronous, so it comes back as a Promise and noteRequest waits for it.
  function liDecode(text, url) {
    var fmt = '';
    try { fmt = new URL(url).searchParams.get('fmt') || ''; } catch (e) {}
    var t = String(text || '').replace(/\s+/g, '');
    if (!t || (fmt !== 'g' && fmt !== 'b') || !/^[A-Za-z0-9+\/=_-]+$/.test(t)) return null;
    var bin;
    try { bin = atob(t.replace(/-/g, '+').replace(/_/g, '/')); } catch (e) { return null; }
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (fmt === 'b') {
      try { return new TextDecoder().decode(bytes); } catch (e) { return null; }
    }
    if (typeof DecompressionStream !== 'function' || typeof Response !== 'function') return null;
    try {
      return new Response(new Blob([bytes]).stream()
        .pipeThrough(new DecompressionStream('gzip'))).text();
    } catch (e) { return null; }
  }
  function bodyToText(body) {
    if (body == null) return null;
    if (typeof body === 'string') return body;
    try {
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        var parts = [];
        body.forEach(function (v, k) { parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v))); });
        return parts.join('&');
      }
    } catch (e) {}
    return null;   // Blob / ArrayBuffer — read asynchronously at the call site
  }
  // A parameter whose VALUE is a JSON object is an envelope, not an attribute.
  // Tealium's first-party collect POST is the case that matters:
  //   gdpr=1&gdpr_consent=CQok…&data={"page_category":"home","loader.cfg":{…}}
  // Left alone, that whole payload is one opaque string — three parameters, none
  // of them catalogued, and no diff against the utag call possible. Unwrapped, the
  // contents merge in at the top level under their real names, so they land in
  // their normal catalogue groups and the diff works as it does for a GET beacon.
  //
  // Merged flat rather than prefixed ('page_category', not 'data.page_category')
  // because the envelope is transport: the attribute's real name is the inner one.
  // The row records which parameters were unwrapped, so the parameter list never
  // silently disagrees with what you see in the Network tab.
  // The envelope nests TWICE. The form parameter data= holds a JSON document
  // which itself has a 'data' member holding the UDO:
  //   data={"loader.cfg":{…},"data":{"page_category":"listing",…}}
  // Flattening that blindly yields 'data.page_category', which is catalogued
  // nowhere, groups nowhere, and makes the diff report the entire payload as
  // missing. eventsFromJSON already knows this convention — it is the same shape
  // the JSON POST bodies use — so envelopes go through it rather than through a
  // raw flatten, and the UDO comes out under its real attribute names.
  //
  // Returns a LIST: an envelope is allowed to contain a batch of events, and each
  // one becomes its own row.
  function expandEnvelopes(d) {
    var base = {}, expanded = [], events = null;
    Object.keys(d).forEach(function (k) {
      var v = d[k];
      if (typeof v !== 'string') { base[k] = v; return; }
      var t = v.replace(/^\s+/, '');
      if (t.charAt(0) !== '{' && t.charAt(0) !== '[') { base[k] = v; return; }
      var parsed = null;
      try { parsed = JSON.parse(t); } catch (e) { base[k] = v; return; }
      if (!parsed || typeof parsed !== 'object') { base[k] = v; return; }
      var evs = eventsFromJSON(parsed);
      if (!evs.length) { base[k] = v; return; }
      events = (events || []).concat(evs);
      expanded.push(k);
    });
    if (!events) return { list: [base], expanded: expanded };
    // Envelope-level parameters (gdpr, gdpr_consent) ride along on every event;
    // the unwrapped payload wins on a collision, being the actual attribute.
    return {
      expanded: expanded,
      list: events.map(function (ev) {
        var o = {};
        Object.keys(base).forEach(function (k) { o[k] = base[k]; });
        Object.keys(ev).forEach(function (k) { o[k] = ev[k]; });
        return o;
      })
    };
  }
  // Per-tag summary from the loader block. Only 'send' and 'consent' are read,
  // because those two are unambiguous; nothing else is interpreted.
  function tagSummary(d) {
    var ids = {}, n = 0, sending = 0, blocked = 0;
    Object.keys(d).forEach(function (k) {
      var m = /^loader\.cfg\.([^.]+)\.(.+)$/.exec(k);
      if (!m) return;
      if (!ids[m[1]]) { ids[m[1]] = true; n++; }
      if (m[2] === 'send' && String(d[k]) === '1') sending++;
      if (m[2] === 'consent' && String(d[k]) === '0') blocked++;
    });
    if (!n) return '';
    return n + ' configured  ·  ' + sending + ' with send=1' +
      (blocked ? '  ·  ' + blocked + ' with consent=0' : '');
  }
  function paramsFromBody(body) {
    var t = bodyToText(body);
    if (t == null) return [];
    t = t.replace(/^\s+/, '');
    if (!t) return [];
    if (t.charAt(0) === '{' || t.charAt(0) === '[') {
      try { return eventsFromJSON(JSON.parse(t)); }
      catch (e) { return [{ _unparsed_body: t.slice(0, 400) }]; }
    }
    if (t.indexOf('=') > -1) return [parseQuery(t)];
    return [{ _body: t.slice(0, 400) }];
  }
  // Every Tealium hit carries tealium_random and a timestamp — but only the image
  // transport puts them in the URL. A beacon/fetch/xhr POST carries the whole
  // payload in the BODY, so its URL is byte-identical every time:
  //   …/i.gif?gdpr=1&gdpr_consent=<static TCF string>
  // Keying on the URL alone therefore swallowed every Collect POST fired within
  // NET_DEDUPE_MS of the previous one, and a swallowed row is indistinguishable
  // from a beacon that never fired.
  //
  // So: when a hook hands us a body, the key is url + body, and two real requests
  // are two rows. When it does not — every PerformanceObserver replay — fall back
  // to matching the URL alone, which is what suppresses the observer's echo of a
  // request a wrapper already recorded richly.
  var netSeen = [];
  function netSig(text) {
    var t = text == null ? '' : String(text);
    if (!t) return '';
    var h = 5381;
    for (var i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return t.length + ':' + h.toString(36);
  }
  function netDupe(url, bodyText) {
    var now = new Date().getTime();
    netSeen = netSeen.filter(function (e) { return now - e[1] <= NET_DEDUPE_MS; });
    var sig = netSig(bodyText);
    for (var i = 0; i < netSeen.length; i++) {
      if (netSeen[i][0] !== url) continue;
      if (!sig) return true;                    // bodyless sighting = observer echo
      if (netSeen[i][2] === sig) return true;   // same URL AND same body = one request, two hooks
    }
    netSeen.push([url, now, sig]);
    if (netSeen.length > 200) netSeen = netSeen.slice(-200);
    return false;
  }
  function sameValue(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) {
      return JSON.stringify([].concat(a)) === JSON.stringify([].concat(b));
    }
    if (a && typeof a === 'object') return asText(a) === String(b);
    return String(a) === String(b);
  }
  // Links a beacon to the utag call that produced it, then reports what changed
  // in between. Only the ticked keys are listed — the total is counted over the
  // whole payload so the headline number stays honest.
  function linkNet(row, d) {
    var now = new Date().getTime();
    var src = null, link = '';
    if (activeUdo) { src = activeUdo; link = 'direct'; }
    else if (lastUdo && (now - lastUdo.at) <= NET_LINK_WINDOW_MS) { src = lastUdo; link = 'async'; }
    if (!src) return;
    // An async attachment has lost the dispatch link, so it must EARN the label:
    // the beacon has to name the same event as the utag payload. A beacon with no
    // event name to compare — a visitor-profile lookup, say — is not corroborated
    // by the mere fact that a utag call happened recently, so it stays unverified
    // and is never diffed. Absence of contradiction is not corroboration.
    if (link === 'async') {
      var be = d.tealium_event, ue = src.payload && src.payload.tealium_event;
      if (!be || !ue || String(be) !== String(ue)) link = 'unverified';
    }
    row._net.link = link;
    row._net.paired = {
      time: src.row._time,
      type: src.row._type,
      event: (src.row.data && src.row.data.tealium_event) || '',
      interaction_id: (src.row.data && src.row.data.interaction_id) || '',
      after_ms: now - src.at
    };
    if (link === 'unverified' || row._type !== 'beacon') return;
    var isOn = enabledMatcher();
    var missing = [], changed = [], total = 0;
    Object.keys(src.payload || {}).forEach(function (k) {
      var v = src.payload[k];
      if (v === undefined || v === null || v === '') return;
      if (NET_DIFF_IGNORE.test(k)) return;
      if (!hasOwn(d, k)) {
        total++;
        if (isOn(k)) missing.push(k);
      } else if (!sameValue(v, d[k])) {
        if (isOn(k)) changed.push(k + ' — utag "' + fmtValue(v) + '" vs beacon "' + fmtValue(d[k]) + '"');
      }
    });
    if (missing.length) row._net.missing = missing;
    if (changed.length) row._net.changed = changed;
    if (total) row._net.missing_total = total;
  }
  // The headline for a vendor pixel. Every vendor names its event parameter
  // differently, so the endpoint declares which one to read. Google Ads is the
  // exception: its conversion id sits in the path (/pagead/conversion/AW-123/…),
  // which is the only identifying thing a remarketing hit has.
  function vendorEvent(info, d) {
    var keys = info.endpoint.eventKey || ['event'];
    for (var i = 0; i < keys.length; i++) {
      var v = d[keys[i]];
      if (v !== undefined && v !== null && v !== '') return asText(v);
    }
    // An endpoint that carries no event parameter at all — a config or lookup
    // fetch — can still say what it is. Without this the row prints its endpoint
    // id and then nothing, which reads like an event whose name went missing
    // rather than like a request that never had one.
    // A batch can mix item kinds under one endpoint (Snapchat's does), so the
    // name may be a function of the row rather than a fixed string.
    var en = info.endpoint.eventName;
    if (typeof en === 'function') en = en(d);
    if (en) return en;
    var m = /\/pagead\/(?:1p-)?(?:viewthrough)?(?:conversion|user-list)\/([^\/?]+)/i.exec(info.path || '');
    return m ? m[1] : '';
  }
  function buildNet(info) {
    var d = info.params || {};
    // On a first-party collect domain the account and profile are in the PATH,
    // not the parameters: /treehouse/treehouse-cdp/2/i.gif
    var fp = /^\/([^\/]+)\/([^\/]+)\/\d+\/(i\.gif|event|bulk-event)$/i.exec(info.path || '');
    var row = {
      _time: new Date().toISOString().slice(11, 23),
      _kind: 'net',
      _via: info.transport,
      _type: info.endpoint.kind === 'visitor' ? 'visitor'
           : info.endpoint.kind === 'vendor'  ? 'pixel' : 'beacon',
      _path: location.pathname, _host: location.hostname,
      _fields: Object.keys(d).length,
      _net: {
        endpoint: info.endpoint.id,
        method: info.method || 'GET',
        transport: info.transport,
        url: String(info.url || '').slice(0, 1500),
        host: info.host || '',
        req_path: info.path || '',
        account: d.tealium_account || d['ut.account'] || (fp ? fp[1] : ''),
        profile: d.tealium_profile || d['ut.profile'] || d['tealium.collect.profile'] || (fp ? fp[2] : ''),
        env: d.tealium_environment || d['ut.env'] || '',
        datasource: d.tealium_datasource || d['tealium.collect.datasourcekey'] || '',
        vendor: info.endpoint.vendor || '',
        route: fp ? (fp[1] + ' / ' + fp[2]) : '',
        // A vendor pixel has no tealium_event; its own event name is the useful
        // headline, so fall back to it for pixels only.
        event: d.tealium_event || (info.endpoint.kind === 'vendor' ? vendorEvent(info, d) : ''),
        bytes_out: info.bytes_out || 0
      },
      data: {}
    };
    // Which tag manager fired this. Computed here, while the stack that made the
    // request is still live — a row cannot be re-attributed later.
    var fb = firedBy(d, info.endpoint.id, info.url);
    row._net.fired_by = fb.name;
    row._net.fired_by_id = fb.container;
    if (fb.script) row._net.fired_by_script = fb.script;
    if (fb.tag) row._net.fired_by_tag = fb.tag;
    if (fb.dispatcher) row._net.fired_by_dispatcher = fb.dispatcher;
    if (fb.command) row._net.fired_by_command = fb.command;
    // Fan-out grouping (Google Ads): which event this request is one leg of.
    try {
      var gk = groupKeyFor(row._net, d, info.url, fb);
      if (gk) {
        groupSize[gk] = (groupSize[gk] || 0) + 1;
        row._net.group = gk;
        row._net.leg = legName(row._net, d, info.url);
        row._net.leg_n = groupSize[gk];
        if (groupMeta[gk].repeat_ms != null) row._net.repeat_ms = groupMeta[gk].repeat_ms;
        if (!groupMeta[gk].container && fb.container) groupMeta[gk].container = fb.container;
        // A leg that joined a gtag COMMAND's group by a weaker link (the auid)
        // because it carries no AW id to match the command on: Google's
        // ad.doubleclick.net/ccm/s/collect companion of ccm/collect. Its own
        // stack names only gtag.js, which is owned by whoever inserted it —
        // GTM on huurwoningen.com — so it was reported as GTM while every
        // sibling in the same line said Tealium. The command is the better
        // witness, so the leg takes the container the group already proved.
        var gc = groupMeta[gk].container;
        if (/^cmd:/.test(gk) && gc && !fb.cmd_seq && !fb.confirmed && !fb.conflict &&
            fb.container !== gc) {
          fb.dispatcher = fb.script || fb.dispatcher;
          fb.container = gc;
          fb.name = (containerById(gc) || {}).name || gc;
          fb.how = gc + ':command';
          fb.basis = 'leg of the gtag command its siblings matched';
          row._net.fired_by = fb.name;
          row._net.fired_by_id = gc;
          if (fb.dispatcher) row._net.fired_by_dispatcher = fb.dispatcher;
        }
        // A later leg often has the better event name (ccm/collect says
        // page_view where the config ping says gtag.config): keep the head's.
        if (groupMeta[gk].event && !row._net.event) row._net.event = groupMeta[gk].event;
      }
    } catch (e) {}
    if (fb.how) row._net.fired_by_how = fb.how;
    if (fb.confirmed) row._net.fired_by_confirmed = true;
    if (fb.basis) row._net.fired_by_basis = fb.basis;
    if (fb.conflict) row._net.fired_by_conflict = fb.conflict;
    // Only on a conflict: the inline chip names BOTH sides, and the stack's
    // container alone would not say what it disagrees with.
    if (fb.conflict && fb.declared) row._net.fired_by_declared = fb.declared;
    if (info.batch) row._net.batch = info.batch;
    if (info.wire_params && info.wire_params !== row._fields) row._net.wire_params = info.wire_params;
    if (info.expanded && info.expanded.length) row._net.expanded = info.expanded;
    var tags = tagSummary(d);
    if (tags) row._net.tags = tags;
    splitPayload(row, d, NET_RAW_MAX_FIELDS, NET_RAW_MAX_LEN);
    linkNet(row, d);
    return row;
  }
  // Requests whose body is still being decoded, keyed by URL, each holding the
  // late facts (timing, status) that arrived for it in the meantime. Without
  // this the PerformanceObserver, finding no row yet, would log the request a
  // second time, bodyless, before the decoded one landed.
  var netPending = {};
  function noteRequest(url, method, body, transport, patch, decoded) {
    try {
      var abs = absUrl(url);
      var ep = endpointFor(abs);
      // Not a known endpoint: hand it to discovery, which decides whether it
      // looks like a tracking hit and remembers it as a survey line if so.
      if (!ep) {
        if (sourceOn('disc')) {
          try { discConsider(abs, method, body, transport); } catch (e) {}
        }
        return false;
      }
      if (!sourceOn('net')) return false;      // paused: nothing parsed, nothing stored
      // A vendor that packs its body (LinkedIn's base64 and gzip) is unpacked
      // first, so everything below sees JSON like any other POST. An async
      // unpack re-enters here once it is done, flagged so it is not unpacked
      // twice; one that fails keeps the raw body under a key of its own rather
      // than letting parseQuery shred it into a nonsense parameter name.
      if (ep.decode && !decoded) {
        var packed = bodyToText(body);
        var dec = packed != null ? ep.decode(packed, abs) : null;
        if (dec && typeof dec.then === 'function') {
          netPending[abs] = netPending[abs] || [];
          var att0 = attributionFor();
          var resume = function (t) {
            var late = netPending[abs] || [];
            delete netPending[abs];
            var p2 = {};
            late.concat(patch ? [patch] : []).forEach(function (o) {
              Object.keys(o).forEach(function (k) { p2[k] = o[k]; });
            });
            withAtt(att0, function () {
              noteRequest(url, method,
                t != null ? t : JSON.stringify({ _undecoded_body: String(packed).slice(0, 400) }),
                transport, Object.keys(p2).length ? p2 : null, true);
            });
          };
          dec.then(resume, function () { resume(null); });
          return true;
        }
        if (typeof dec === 'string') body = dec;
      }
      var bodyText = bodyToText(body);
      if (netDupe(abs, bodyText)) return false;
      var q = {}, host = '', path = abs;
      try { var U = new URL(abs); q = parseQuery(U.search); host = U.hostname; path = U.pathname; } catch (e) {}
      var bodies = paramsFromBody(body);
      if (!bodies.length) bodies = [null];
      // One request can yield several rows: a batched body, an envelope holding a
      // batch, or both. Flatten that to a single list first so the batch numbering
      // counts real rows rather than one of the two nestings.
      var units = [];
      for (var i = 0; i < bodies.length; i++) {
        var raw = {};
        Object.keys(q).forEach(function (k) { raw[k] = q[k]; });
        if (bodies[i]) { var b = bodies[i]; Object.keys(b).forEach(function (k) { raw[k] = b[k]; }); }
        // Only Tealium's own endpoints wrap their payload in a JSON envelope. A
        // vendor parameter that merely HOLDS a JSON string is a value, not a
        // batch: TikTok's Metadata event sends the page's JSON-LD blocks as
        // content_data.json_ld='[{…},{…},{…}]', and unwrapping it split one
        // event into three rows of schema.org fields. Meta's cd[contents] is
        // the same shape. Vendors that really batch are split in eventsFromJSON.
        var ex = ep.kind === 'vendor' ? { list: [raw], expanded: [] } : expandEnvelopes(raw);
        var wire = Object.keys(raw).length;
        ex.list.forEach(function (p) {
          units.push({ params: p, wire: wire, expanded: ex.expanded });
        });
      }
      var recorded = false;
      units.forEach(function (u, idx) {
        var row = buildNet({
          url: abs, host: host, path: path, method: method, transport: transport,
          endpoint: ep, params: u.params,
          wire_params: u.wire,
          expanded: u.expanded,
          bytes_out: abs.length + (bodyText ? bodyText.length : 0),
          batch: units.length > 1 ? { index: idx + 1, of: units.length } : null
        });
        if (patch) Object.keys(patch).forEach(function (k) { row._net[k] = patch[k]; });
        if (push(row)) recorded = true;
      });
      return recorded;
    } catch (e) { return false; }
  }
  // Late-arriving facts about a request already logged. The row was printed
  // before the response existed, so an error status is announced separately
  // rather than silently landing in the export.
  function enrich(url, patch) {
    try {
      var abs = absUrl(url).slice(0, 1500);
      var rows = load(), stop = Math.max(0, rows.length - 40), hit = false;
      for (var i = rows.length - 1; i >= stop; i--) {
        var r = rows[i];
        if (kindOf(r) !== 'net' || !r._net || r._net.url !== abs) continue;
        if (r._net.status != null && patch.status != null) continue;
        Object.keys(patch).forEach(function (k) { if (patch[k] != null) r._net[k] = patch[k]; });
        hit = true;
        break;
      }
      if (hit) {
        save(rows);
        if (patch.status && !(patch.status >= 200 && patch.status < 400)) {
          console.log('%c[CAP] beacon returned ' + patch.status + '%c  ' + abs.slice(0, 160),
            'background:#e53935;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
        }
      }
      return hit;
    } catch (e) { return false; }
  }
  function installNetHooks() {
    // fetch
    try {
      if (typeof window.fetch === 'function' && !window.fetch.__cap) {
        var of = window.fetch;
        var wf = function (input, init) {
          var url = '', method = 'GET', body = null;
          try {
            if (typeof input === 'string') url = input;
            else if (input && input.url) { url = input.url; method = input.method || method; }
            else url = String(input || '');
            if (init) { method = init.method || method; body = init.body; }
          } catch (e) {}
          var logged = noteRequest(url, method, body, 'fetch');
          var p = of.apply(this, arguments);
          if (logged && p && p.then) {
            p.then(function (res) { enrich(url, { status: res && res.status }); },
                   function () { enrich(url, { status: 'failed' }); });
          }
          return p;
        };
        wf.__cap = true;
        window.fetch = wf;
      }
    } catch (e) {}
    // XMLHttpRequest
    try {
      var xo = XMLHttpRequest.prototype.open, xs = XMLHttpRequest.prototype.send;
      if (xo && !xo.__cap) {
        var wo = function (m, u) { this.__capM = m; this.__capU = u; return xo.apply(this, arguments); };
        wo.__cap = true;
        XMLHttpRequest.prototype.open = wo;
        var ws = function (b) {
          var self = this;
          if (noteRequest(self.__capU, self.__capM, b, 'xhr')) {
            try {
              self.addEventListener('loadend', function () { enrich(self.__capU, { status: self.status }); });
            } catch (e) {}
          }
          return xs.apply(this, arguments);
        };
        ws.__cap = true;
        XMLHttpRequest.prototype.send = ws;
      }
    } catch (e) {}
    // sendBeacon — a Blob body can only be read asynchronously, so that row is
    // recorded a microtask later. It still wins the dedupe race against the
    // PerformanceObserver, which does not run until the next task.
    try {
      if (navigator.sendBeacon && !navigator.sendBeacon.__cap) {
        var ob = navigator.sendBeacon;
        var wb = function (url, data) {
          try {
            if (data && typeof data.text === 'function' && typeof data.size === 'number') {
              // Read asynchronously, so the caller's stack is taken now.
              var batt = attributionFor();
              data.text().then(function (t) {
                withAtt(batt, function () { noteRequest(url, 'POST', t, 'beacon'); });
              }, function () {
                withAtt(batt, function () { noteRequest(url, 'POST', null, 'beacon'); });
              });
            } else noteRequest(url, 'POST', data, 'beacon');
          } catch (e) {}
          return ob.apply(navigator, arguments);
        };
        wb.__cap = true;
        navigator.sendBeacon = wb;
      }
    } catch (e) {}
    // img.src — the classic i.gif transport. Wrapping the prototype's own setter
    // catches new Image() and document.createElement('img') alike, and passes
    // straight through to the native setter so nothing about loading changes.
    try {
      var dsc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      if (dsc && dsc.set && !dsc.set.__cap) {
        var ns = function (v) {
          try { noteRequest(v, 'GET', null, 'image'); } catch (e) {}
          return dsc.set.call(this, v);
        };
        ns.__cap = true;
        Object.defineProperty(HTMLImageElement.prototype, 'src', {
          get: dsc.get, set: ns, configurable: true, enumerable: dsc.enumerable
        });
      }
    } catch (e) {}
    // dataLayer.push — records every gtag command with its caller, so a Google
    // hit sent later by gtag.js can be attributed to the container that asked
    // for it. See GTAG COMMANDS.
    installGtagCommandHook();
    // script.src — not a request we log, but the record of WHO loaded WHAT,
    // which is what lets a later pixel be attributed to the library that fired
    // it rather than to nobody. Same prototype-setter trick as the image hook.
    try {
      var sdsc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
      if (sdsc && sdsc.set && !sdsc.set.__cap) {
        var nss = function (v) {
          try { noteScript(v, this); } catch (e) {}
          return sdsc.set.call(this, v);
        };
        nss.__cap = true;
        Object.defineProperty(HTMLScriptElement.prototype, 'src', {
          get: sdsc.get, set: nss, configurable: true, enumerable: sdsc.enumerable
        });
      }
    } catch (e) {}
    // setAttribute('src') on a script — the route the setter above never sees,
    // and the one Tealium's own tag loader takes: utag.ut.loader builds every
    // tag's <script> with b.setAttribute('src', o.src). Missing it meant no
    // library a Tealium tag loaded was ever recorded as Tealium's, so a vendor
    // whose loader script fetches a second file that sends the hits (LinkedIn's
    // insight.min.js, TikTok's events.js) had those hits put down to page code.
    // Filtered to script elements and the one attribute before doing anything,
    // since every setAttribute on the page passes through here.
    try {
      var osa = Element.prototype.setAttribute;
      if (osa && !osa.__cap) {
        var wsa = function (name, value) {
          try {
            if (this instanceof HTMLScriptElement && String(name).toLowerCase() === 'src') {
              noteScript(value, this);
            }
          } catch (e) {}
          return osa.apply(this, arguments);
        };
        wsa.__cap = true;
        Element.prototype.setAttribute = wsa;
      }
    } catch (e) {}
    // form submit — fbevents.js under Meta's SmartSetup posts through a hidden
    // iframe-targeted form rather than fetch/XHR/beacon/image. Both submit()
    // and requestSubmit() are wrapped, plus a capturing 'submit' listener for
    // forms submitted by a real click; requestSubmit() triggers the listener
    // too, so a per-form flag dedupes the double report.
    try {
      var formDedupe = typeof WeakSet === 'function' ? new WeakSet() : null;
      var noteFormSubmit = function (form) {
        try {
          if (!form || form.tagName !== 'FORM') return;
          if (formDedupe) {
            if (formDedupe.has(form)) return;
            formDedupe.add(form);
            Promise.resolve().then(function () { formDedupe.delete(form); });
          }
          var url = form.getAttribute('action') || form.action || location.href;
          var method = (form.getAttribute('method') || form.method || 'GET').toUpperCase();
          var body = null;
          try { body = new FormData(form); } catch (e) {}
          noteRequest(url, method, body, 'form');
        } catch (e) {}
      };
      var fsub = HTMLFormElement.prototype.submit;
      if (fsub && !fsub.__cap) {
        var wfsub = function () {
          noteFormSubmit(this);
          return fsub.apply(this, arguments);
        };
        wfsub.__cap = true;
        HTMLFormElement.prototype.submit = wfsub;
      }
      var frsub = HTMLFormElement.prototype.requestSubmit;
      if (frsub && !frsub.__cap) {
        var wfrsub = function () {
          noteFormSubmit(this);
          return frsub.apply(this, arguments);
        };
        wfrsub.__cap = true;
        HTMLFormElement.prototype.requestSubmit = wfrsub;
      }
      document.addEventListener('submit', function (e) { noteFormSubmit(e.target); }, true);
    } catch (e) {}
  }
  function installPerf() {
    if (!window.PerformanceObserver) return;
    function handle(entries) {
      entries.forEach(function (e) {
        try {
          if (!e || !e.name || !endpointFor(e.name)) return;
          var patch = {};
          if (e.duration) patch.duration_ms = Math.round(e.duration);
          if (e.transferSize) patch.bytes_in = e.transferSize;
          if (e.responseStatus) patch.status = e.responseStatus;
          if (enrich(e.name, patch)) return;
          if (netPending[e.name]) { netPending[e.name].push(patch); return; }
          noteRequest(e.name, e.initiatorType === 'beacon' ? 'POST' : 'GET', null,
                      'perf:' + (e.initiatorType || '?'), patch);
        } catch (err) {}
      });
    }
    try {
      new PerformanceObserver(function (list) { handle(list.getEntries()); })
        .observe({ type: 'resource', buffered: true });
    } catch (e) {
      try {
        new PerformanceObserver(function (list) { handle(list.getEntries()); })
          .observe({ entryTypes: ['resource'] });
        if (performance.getEntriesByType) handle(performance.getEntriesByType('resource'));
      } catch (e2) {}
    }
  }
  // ───────────────────────────────────────────────────────────────────────────
  // Export — respects the field picker
  // ───────────────────────────────────────────────────────────────────────────
  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  function visibleRows() {
    return load().filter(function (r) {
      return sourceOn(kindOf(r)) && pillOn(pillKey(r));
    }).map(function (r) {
      var on = displayMatcher(r);
      var o = { _time: r._time, _kind: kindOf(r), _type: r._type, _via: r._via,
                _host: r._host, _path: r._path, _fields: r._fields, data: {} };
      if (r._extra) { o._uncat = r._uncat; o._extra = r._extra; }
      if (r._empty_n) { o._empty_n = r._empty_n; o._empty = r._empty; }
      if (r._net) { o._net = r._net; }
      if (r._dom) { o._dom = r._dom; }
      if (r._afterClick) { o._afterClick = r._afterClick; }
      Object.keys(r.data).forEach(function (k) { if (on(k)) o.data[k] = r.data[k]; });
      return o;
    });
  }
  // Counts what the badge is actually showing, so muting a vendor makes the
  // number drop rather than promising rows the panel will not display.
  function countBy(kind) {
    return load().filter(function (r) {
      // A fan-out group counts once: its legs are one event on the wire.
      if (kind === 'net' && r._net && r._net.group && r._net.leg_n > 1) return false;
      return kindOf(r) === kind && pillOn(pillKey(r));
    }).length;
  }
  function toJSON() { return JSON.stringify(visibleRows(), null, 2); }
  function toCSV() {
    var rows = visibleRows();
    var meta = ['_time', '_kind', '_type', '_via', '_host', '_path', '_fields',
                '_net_endpoint', '_net_method', '_net_transport', '_net_status', '_net_ms',
                '_net_bytes_out', '_net_profile', '_net_route', '_net_datasource', '_net_link',
                '_net_from', '_net_missing', '_net_changed', '_net_wire_params',
                '_net_expanded', '_net_tags', '_net_fired_by', '_net_fired_by_how',
                '_net_fired_by_script', '_net_fired_by_basis', '_net_group', '_net_leg', '_net_url',
                '_dom_interaction_id', '_dom_element_text', '_dom_component_name',
                '_dom_classes', '_dom_form', '_dom_link', '_dom_mismatch', '_extra'];
    // Derived columns: the markup's own view of the element that was engaged with,
    // and the wire facts for beacon rows. Both sources share the attribute columns
    // that follow, so a utag row and its beacon line up side by side.
    function metaVal(r, m) {
      var a = r._dom && r._dom.analytics, el = r._dom && r._dom.element, f = r._dom && r._dom.form;
      var n = r._net;
      switch (m) {
        case '_net_endpoint':  return n ? n.endpoint : '';
        case '_net_method':    return n ? n.method : '';
        case '_net_transport': return n ? n.transport : '';
        case '_net_status':    return n && n.status != null ? n.status : '';
        case '_net_ms':        return n && n.duration_ms != null ? n.duration_ms : '';
        case '_net_bytes_out': return n && n.bytes_out ? n.bytes_out : '';
        case '_net_profile':   return n ? [n.account, n.profile, n.env].filter(Boolean).join('/') : '';
        case '_net_route':     return n ? (n.route || '') : '';
        case '_net_datasource':return n ? n.datasource : '';
        case '_net_link':      return n ? (n.link || '') : '';
        case '_net_from':      return n && n.paired ? (n.paired.type + ' ' + n.paired.time) : '';
        case '_net_missing':   return n && n.missing ? n.missing.join(' ; ') : '';
        case '_net_changed':   return n && n.changed ? n.changed.join(' ; ') : '';
        case '_net_wire_params': return n && n.wire_params != null ? n.wire_params : '';
        case '_net_expanded':  return n && n.expanded ? n.expanded.join(' ; ') : '';
        case '_net_tags':      return n ? (n.tags || '') : '';
        case '_net_group':     return n ? (n.group || '') : '';
        case '_net_leg':       return n ? (n.leg ? n.leg + (n.leg_n ? ' #' + n.leg_n : '') + (n.repeat_ms != null ? ' REPEAT +' + n.repeat_ms + 'ms' : '') : '') : '';
        case '_net_fired_by':  return n ? (n.fired_by || '') : '';
        case '_net_fired_by_how': return n ? (n.fired_by_how || '') : '';
        case '_net_fired_by_script': return n ? [n.fired_by_script, n.fired_by_dispatcher ? 'sent by ' + n.fired_by_dispatcher : '', n.fired_by_command].filter(Boolean).join(' · ') : '';
        case '_net_fired_by_basis': return n ? (n.fired_by_conflict ? 'CONFLICT ' + n.fired_by_conflict : (n.fired_by_basis || '')) : '';
        case '_net_url':       return n ? n.url : '';
        case '_dom_interaction_id': return a ? a.interaction_id : '';
        case '_dom_element_text':   return a ? a.element_text : '';
        case '_dom_component_name': return a ? a.component_name : '';
        case '_dom_classes':        return el ? el.classes : '';
        case '_dom_form':           return f ? ((f.method || '') + ' ' + (f.action || '')).trim() : '';
        case '_dom_mismatch':       return r._dom && r._dom.mismatch ? r._dom.mismatch.join(' ; ') : '';
        case '_dom_link':           return r._dom ? r._dom.link : '';
        default: return r[m];
      }
    }
    // Columns are the concrete keys actually present, ordered by catalogue group
    // (a wildcard entry can expand to several real columns).
    var seen = {}, cols = [];
    rows.forEach(function (r) { Object.keys(r.data).forEach(function (k) { seen[k] = true; }); });
    var taken = {};
    groups().forEach(function (g) {
      var inGroup = makeMatcher(g.keys);
      Object.keys(seen).forEach(function (k) {
        if (!taken[k] && inGroup(k)) { taken[k] = true; cols.push(k); }
      });
    });
    function esc(v) {
      if (v === undefined || v === null) return '';
      var s = asText(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var lines = [meta.concat(cols).join(',')];
    rows.forEach(function (r) {
      lines.push(meta.map(function (m) { return esc(metaVal(r, m)); })
        .concat(cols.map(function (c) { return esc(r.data[c]); })).join(','));
    });
    return lines.join('\n');
  }
  function download(text, filename, mime) {
    var blob = new Blob([text], { type: mime + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
  }
  function copy(text, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    } else {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta); done(ok);
    }
  }
  // ───────────────────────────────────────────────────────────────────────────
  // Floating panel
  //
  // Event handling note: the widget lives in a shadow root, and the ONLY place
  // propagation is stopped is a bubble-phase listener on the host element. An
  // earlier version blocked in the capture phase on an inner node, which killed
  // the widget's own handlers before they ran — that was the dead-click bug.
  // Drag listeners use capture on window so they still fire while the pointer
  // is over the host.
  // ───────────────────────────────────────────────────────────────────────────
  var badgeEl = null, panelEl = null, hostEl = null, toastEl = null, fieldsEl = null, discEl = null;
  var legendEl = null;
  // Reassigned when the panel is built; a no-op before that so a toggle fired
  // from the console helpers cannot throw.
  var renderLegend = function () {};
  var renderLabelToggle = function () {};
  // Keeps the ticked count on the Fields button in step with the picker below it.
  var renderFieldsButton = function () {};
  // Badge reads "utag · beacons", and drops the half you have paused.
  function refreshBadge() {
    if (!badgeEl) return;
    var s = sources(), u = countBy('udo'), n = countBy('net'), parts = [];
    if (s.udo !== false) parts.push(String(u));
    if (s.net !== false) parts.push(String(n));
    badgeEl.textContent = parts.length ? parts.join(' · ') : '—';
    badgeEl.title = u + ' utag events and ' + n + ' beacons in the store';
  }
  // Redraws the Fields picker only if it is open. The picker is built lazily,
  // so this must tolerate being called before the panel exists.
  function refreshFields() {
    if (fieldsEl && fieldsEl.style.display !== 'none') renderFields();
  }
  function toast(msg, ok) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.style.color = ok === false ? '#ff8a80' : '#b9f6ca';
    toastEl.style.opacity = '1';
    setTimeout(function () { toastEl.style.opacity = '0'; }, 1800);
  }
  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }
  // A scoped group belongs to a vendor, and that vendor has a switch in the
  // legend. Muting it stops those rows being captured at all, so their
  // parameters are dead weight in the picker — 50-odd checkboxes for a vendor
  // that cannot produce a row. Unscoped groups apply to every row and are never
  // hidden: 'Reddit' holds utag-side attributes that still arrive on a Tealium
  // beacon after the Reddit PIXEL has been muted, so tying it to the pill would
  // hide fields that are genuinely still in play.
  function groupMuted(g) {
    if (!g.scope || !g.scope.endpoint || !g.scope.endpoint.length) return false;
    return g.scope.endpoint.every(function (ep) { return !pillOn(ep); });
  }
  // ── The Fields picker ──────────────────────────────────────────────────────
  // Two halves, deliberately: a shell built ONCE, and a list rebuilt on every
  // keystroke. The old picker rebuilt everything, which is why it could never
  // have a search box — the input would be destroyed mid-word, taking the caret
  // and the focus with it. Splitting them is what makes filtering possible, and
  // filtering is what a list of 300-odd checkboxes actually needs.
  var fieldsUI = null;
  var fieldQuery = '';
  // Ticked / total across every group the vendor chips have not muted. Muted
  // groups are excluded because they are not on screen either — a total that
  // counted invisible fields would never match what the user can see.
  function fieldStats() {
    var s = enabledSet(), out = { on: 0, total: 0 };
    groups().forEach(function (g) {
      if (groupMuted(g)) return;
      g.keys.forEach(function (k) { out.total++; if (s[qid(g, k)]) out.on++; });
    });
    return out;
  }
  // The search box doubles as the custom-key entry, so there is one input where
  // there used to be a filter-shaped hole at the top and an Add box at the
  // bottom of a very long scroll. Typing a key that already exists finds it;
  // typing one that does not offers to add it. Same gesture either way.
  function addTypedKey() {
    var k = fieldQuery.trim();
    if (!k) return;
    // If the typed key already exists in a catalogue group, tick it there —
    // under that group's qualified id, so a scoped key ends up in the right one.
    var host = null;
    CATALOGUE.forEach(function (g) { if (!host && g.keys.indexOf(k) >= 0) host = g; });
    if (host) {
      setEnabled(qid(host, k), true);
      toast('Ticked ' + k);
    } else {
      var c = customKeys();
      if (c.indexOf(k) < 0) { c.push(k); lsSet(CUSTOM_KEY, c); }
      setEnabled(k, true);
      toast('Added ' + k);
    }
    fieldQuery = '';
    if (fieldsUI) fieldsUI.q.value = '';
    renderFieldList();
  }
  function buildFieldsUI() {
    fieldsEl.textContent = '';
    var bar = el('div');
    bar.className = 'cap-fbar';
    var q = document.createElement('input');
    q.type = 'search';
    q.className = 'cap-fq';
    q.placeholder = 'Search fields, or add a UDO key…';
    q.value = fieldQuery;
    // 'search' fires when the browser's own × clears the box; 'input' alone
    // would leave the list filtered by a query no longer on screen.
    ['input', 'search'].forEach(function (ev) {
      q.addEventListener(ev, function () { fieldQuery = q.value; renderFieldList(); });
    });
    q.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addTypedKey(); }
    });
    bar.appendChild(q);
    var sum = el('div');
    sum.className = 'cap-fsum';
    var count = el('span', 'min-width:0');
    // Right-hand slot: restore-defaults normally, and the add affordance while a
    // search is running, because a half-typed key is never the moment to offer a
    // button that unticks everything you just searched for.
    var act = el('span', null);
    act.className = 'cap-link';
    sum.appendChild(count);
    sum.appendChild(act);
    bar.appendChild(sum);
    var list = el('div');
    var foot = el('div');
    fieldsEl.appendChild(bar);
    fieldsEl.appendChild(list);
    fieldsEl.appendChild(foot);
    fieldsUI = { q: q, count: count, act: act, list: list, foot: foot };
  }
  function renderFieldList() {
    var ui = fieldsUI, on = enabledSet();
    var raw = fieldQuery.trim(), q = raw.toLowerCase();
    ui.list.textContent = '';
    ui.foot.textContent = '';
    var hidden = [], matched = 0, exact = false;
    groups().filter(function (g) {
      if (!groupMuted(g)) return true;
      hidden.push(g.name.replace(/ \(on the wire\)$/, ''));
      return false;
    }).forEach(function (g) {
      var keys = g.keys.filter(function (k) {
        if (k === raw) exact = true;
        if (!q) return true;
        return k.toLowerCase().indexOf(q) >= 0 ||
               String(labelFor(g, k) || '').toLowerCase().indexOf(q) >= 0;
      });
      if (!keys.length) return;
      matched += keys.length;
      // A search is a request to SEE what matched, so it overrides the fold.
      var folded = !q && groupFolded(g);
      var head = el('div');
      head.className = 'cap-fh';
      var chev = el('span', null, folded ? '▶' : '▼');
      chev.className = 'cap-fh-chev';
      var name = el('span', null, g.name);
      name.className = 'cap-fh-name';
      var cnt = el('span');
      cnt.className = 'cap-count';
      head.appendChild(chev);
      head.appendChild(name);
      head.appendChild(cnt);
      // Painted from the snapshot taken at the top of the render — enabledSet()
      // parses localStorage on every call, and asking it once per group turned a
      // keystroke into fifty parses. Only a live toggle needs to re-read.
      function setCount(s) {
        var n = keys.filter(function (k) { return !!s[qid(g, k)]; }).length;
        cnt.textContent = n + '/' + keys.length;
        cnt.className = 'cap-count' + (n ? ' on' : '');
      }
      function syncCount() { setCount(enabledSet()); syncSummary(); }
      // Two buttons, not one label that means both. 'all / none' was a single
      // toggle: clicking the word 'all' when everything was already ticked
      // unticked the group, which is the opposite of what it says.
      var bulk = el('div');
      bulk.className = 'cap-bulk';
      [['all', true], ['none', false]].forEach(function (b) {
        var btn = el('button', null, b[0]);
        btn.title = (b[1] ? 'Show ' : 'Hide ') +
          (q ? 'the ' + keys.length + ' matching' : 'all ' + keys.length) + ' fields in ' + g.name;
        btn.addEventListener('click', function (e) {
          e.stopPropagation();   // the header itself folds; this button must not
          setEnabledMany(keys.map(function (k) { return qid(g, k); }), b[1]);
          renderFieldList();
        });
        bulk.appendChild(btn);
      });
      head.appendChild(bulk);
      head.addEventListener('click', function () {
        if (q) return;   // nothing to remember: the fold is off while filtering
        setGroupFolded(g, !folded);
        renderFieldList();
      });
      if (q) head.style.cursor = 'default';
      ui.list.appendChild(head);
      setCount(on);
      if (folded) return;
      if (g.scope) {
        var scope = el('div', null, 'Only recognised on ' + g.scope.endpoint.join(', ') + ' rows.');
        scope.className = 'cap-scope';
        ui.list.appendChild(scope);
      }
      keys.forEach(function (k) {
        var id = qid(g, k), isOn = !!on[id];
        var row = el('label');
        row.className = 'cap-f' + (isOn ? ' on' : '');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = isOn;
        cb.addEventListener('change', function () {
          setEnabled(id, cb.checked);
          // Repainting one row instead of the list keeps the scroll position,
          // which matters when the box you just ticked is 200 rows down.
          row.className = 'cap-f' + (cb.checked ? ' on' : '');
          syncCount();
        });
        row.appendChild(cb);
        // Label first where there is one, with the raw key alongside in dim
        // monospace — you still need the literal name to search Tealium. Both on
        // ONE line, wrapping only when they do not fit: stacked, a catalogued
        // group was twice as tall as it needed to be.
        var txt = el('span');
        txt.className = 'cap-ftxt';
        var lab = labelFor(g, k);
        if (lab) txt.appendChild(el('span', null, lab));
        var raws = el('span', lab ? null : 'font-size:11px', k);
        raws.className = 'cap-k';
        txt.appendChild(raws);
        row.appendChild(txt);
        ui.list.appendChild(row);
      });
    });
    if (!matched) {
      var empty = el('div', null, q
        ? 'No field matches “' + raw + '”.'
        : 'Nothing to show — every group is muted in the chips above.');
      empty.className = 'cap-empty';
      ui.list.appendChild(empty);
    }
    var note = el('div', null,
      'All catalogued keys are always captured — these boxes filter the console ' +
      'and the exports, including past captures.');
    note.className = 'cap-note';
    ui.foot.appendChild(note);
    // Never let a group vanish silently: a picker that quietly drops Meta reads
    // as a bug, not as a consequence of muting META two panels up.
    if (hidden.length) {
      ui.foot.appendChild(el('div', 'font-size:10px;color:#8d6e63;margin-top:3px',
        hidden.length + ' group' + (hidden.length === 1 ? '' : 's') + ' hidden — ' +
        hidden.join(', ') + ' muted in the chips above.'));
    }
    syncSummary();
    function syncSummary() {
      var s = fieldStats();
      renderFieldsButton();
      ui.count.textContent = q
        ? matched + ' match' + (matched === 1 ? '' : 'es') + ' · ' + s.on + ' of ' + s.total + ' ticked'
        : s.on + ' of ' + s.total + ' fields ticked';
      // Offer the add only for something that is not already a known key —
      // otherwise the search has already found it and Enter would be a no-op.
      if (raw && !exact) {
        ui.act.textContent = '+ add “' + raw + '”';
        ui.act.title = 'Capture and show this UDO key, catalogued or not.';
        ui.act.onclick = addTypedKey;
      } else {
        ui.act.textContent = 'restore defaults';
        ui.act.title = 'Tick the fields this tool ships with and untick everything else.';
        ui.act.onclick = function () {
          lsSet(FIELDS_KEY, DEFAULT_ON.slice());
          renderFieldList();
          toast('Fields restored to defaults');
        };
      }
    }
  }
  function renderFields() {
    if (!fieldsUI) buildFieldsUI();
    renderFieldList();
  }
  // Newest first, because the thing you just triggered is the thing you are
  // looking for. Tealium-fired endpoints sort above the rest within that.
  function discSorted() {
    discFlush();
    var m = discAll();
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) {
      var at = a.origin.indexOf('tealium') === 0, bt = b.origin.indexOf('tealium') === 0;
      if (at !== bt) return at ? -1 : 1;
      return (b.last_ms || 0) - (a.last_ms || 0);
    });
  }
  function renderDiscovered() {
    discEl.textContent = '';
    var list = discSorted();
    if (!list.length) {
      discEl.appendChild(el('div', 'font-size:11px;color:#888;padding:6px 0',
        'Nothing yet. Every third-party request that does not match a known ' +
        'endpoint is checked here; browse the site and anything tracking-shaped ' +
        'will appear.'));
      return;
    }
    discEl.appendChild(el('div', 'font-size:10px;color:#777;margin:2px 0 6px',
      list.length + ' endpoint' + (list.length === 1 ? '' : 's') + ' not in the catalogue. ' +
      'These are surveyed, not captured — promote one to NET_ENDPOINTS to get full rows.'));
    list.forEach(function (d) {
      var box = el('div', 'border-top:1px solid #333;padding:5px 0');
      var tone = d.origin.indexOf('tealium') === 0 ? '#ffb74d' : d.origin === 'page' ? '#90a4ae' : '#777';
      var head = el('div', 'display:flex;gap:6px;align-items:baseline;justify-content:space-between');
      head.appendChild(el('span', 'font-family:ui-monospace,Menlo,monospace;font-size:11px;color:#eee;' +
        'word-break:break-all;min-width:0', d.host + d.path));
      head.appendChild(el('span', 'font-size:10px;color:#888;flex:none', '×' + d.count));
      box.appendChild(head);
      box.appendChild(el('div', 'font-size:10px;color:' + tone + ';margin-top:2px',
        (d.origin === 'tealium:direct' ? 'fired by Tealium directly'
       : d.origin === 'tealium:via'    ? 'fired by ' + d.script + '  (Tealium-loaded)'
       : d.origin === 'page'           ? 'fired by page code — ' + d.script
       : 'origin unknown — seen after the fact')));
      box.appendChild(el('div', 'font-size:10px;color:#777;margin-top:1px',
        d.why.join(', ') + '  ·  ' + Object.keys(d.transports).join('/') +
        '  ·  ' + d.first_seen.slice(0, 8) + '→' + d.last_seen.slice(0, 8)));
      if (d.params && d.params.length) {
        box.appendChild(el('div', 'font-family:ui-monospace,Menlo,monospace;font-size:10px;' +
          'color:#8a8a8a;margin-top:2px;word-break:break-all', d.params.join(' ')));
      }
      discEl.appendChild(box);
    });
    var row = el('div', 'display:flex;gap:4px;margin:8px 0 2px');
    var bc = el('button', 'flex:1;background:#3a3a3a;border:0;color:#eee;border-radius:5px;' +
      'padding:5px 6px;font-weight:700;font-size:11px;font-family:inherit;cursor:pointer', 'Copy JSON');
    bc.addEventListener('click', function () {
      copy(JSON.stringify(discSorted(), null, 2), function (ok) {
        toast(ok ? 'Copied ' + list.length + ' endpoints' : 'Copy failed', ok);
      });
    });
    var bx = el('button', 'flex:none;background:#4a2222;border:0;color:#eee;border-radius:5px;' +
      'padding:5px 8px;font-weight:700;font-size:11px;font-family:inherit;cursor:pointer', 'Clear');
    bx.addEventListener('click', function () {
      discMap = {}; discDirty = true; discFlush();
      renderDiscovered(); refreshBadge(); toast('Discovery cleared');
    });
    row.appendChild(bc); row.appendChild(bx);
    discEl.appendChild(row);
  }
  // A half-built widget is worse than none: hostEl would be set, so every later
  // attempt would short-circuit on the `if (hostEl)` guard and the pill would
  // stay missing for the rest of the session with no way back. So a failure
  // anywhere in construction tears the node down and clears the references,
  // which lets the watchdog try again.
  function buildUI() {
    if (hostEl || !document.body) return;
    try {
      buildUIInner();
    } catch (e) {
      try { if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl); } catch (e2) {}
      hostEl = badgeEl = panelEl = toastEl = fieldsEl = discEl = legendEl = null;
      // Its refs point into the torn-down tree; leaving it set would make the
      // rebuilt picker render into detached nodes and silently show nothing.
      fieldsUI = null;
      console.log('%c[CAP] panel failed to build — retrying shortly%c  ' + (e && e.message),
        'background:#e53935;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    }
  }
  function buildUIInner() {
    var ui = ls(UI_KEY, {});
    hostEl = document.createElement('div');
    hostEl.id = '__tealium_cap_host';
    // Clamped to the viewport. A position dragged on a wide monitor and then
    // reloaded on a narrow window would otherwise put the pill off-screen, which
    // looks exactly like the script having stopped working.
    var vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
    var right = Math.min(Math.max(0, ui.right != null ? ui.right : 16), Math.max(0, vw - 90));
    var bottom = Math.min(Math.max(0, ui.bottom != null ? ui.bottom : 16), Math.max(0, vh - 40));
    hostEl.style.cssText = 'position:fixed;z-index:2147483647;' +
      'right:' + right + 'px;bottom:' + bottom + 'px;';
    document.body.appendChild(hostEl);
    // The one and only propagation guard: bubble phase, on the host, so inner
    // handlers have already run and the site's handlers never see the event.
    ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'keydown']
      .forEach(function (ev) { hostEl.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    var root = hostEl.attachShadow ? hostEl.attachShadow({ mode: 'open' }) : hostEl;
    // Everything else in this panel is styled inline, which is fine for one-off
    // nodes. The Fields picker is not one-off: it is hundreds of rows rebuilt on
    // every keystroke, and it wants :hover and position:sticky, neither of which
    // an inline style can express. A stylesheet in the shadow root cannot leak
    // into the page and the page cannot reach it, so the isolation inline styles
    // were bought for is not given up.
    var css = document.createElement('style');
    css.textContent = [
      // top:-10px, not 0: the panel has 10px of padding, and sticking to the
      // padding edge left a 10px band above the bar where the rows scrolling
      // underneath stayed visible as a sliver of cut-off text.
      '.cap-fbar{position:sticky;top:-10px;background:#1e1e1e;padding:10px 0 6px;z-index:2;',
      '  box-shadow:0 6px 6px -6px rgba(0,0,0,.6)}',
      '.cap-fq{width:100%;box-sizing:border-box;background:#252525;border:1px solid #3a3a3a;',
      '  color:#eee;border-radius:6px;padding:6px 8px;font:11px ui-monospace,Menlo,monospace}',
      '.cap-fq:focus{outline:0;border-color:#4f8fbf;background:#2a2a2a}',
      '.cap-fq::placeholder{color:#6e6e6e;font-family:-apple-system,Segoe UI,Roboto,sans-serif}',
      '.cap-fsum{display:flex;align-items:baseline;justify-content:space-between;gap:6px;',
      '  margin:5px 1px 0;font-size:10px;color:#7d7d7d}',
      '.cap-link{color:#8ecdf5;cursor:pointer;font-weight:600;flex:none}',
      '.cap-link:hover{text-decoration:underline}',
      '.cap-fh{display:flex;align-items:center;gap:6px;margin:9px 0 1px;cursor:pointer;user-select:none}',
      '.cap-fh:hover .cap-fh-name{color:#b6e0fb}',
      '.cap-fh-chev{color:#666;font-size:9px;flex:none;width:7px}',
      '.cap-fh-name{flex:1;min-width:0;font-weight:700;font-size:11px;font-family:inherit;color:#8ecdf5;text-transform:uppercase;',
      '  letter-spacing:.4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.cap-count{flex:none;font:600 10px ui-monospace,Menlo,monospace;color:#8f8f8f;',
      '  background:#2b2b2b;border-radius:999px;padding:1px 6px}',
      '.cap-count.on{color:#0f2231;background:#8ecdf5}',
      '.cap-bulk{flex:none;display:flex;gap:1px}',
      '.cap-bulk button{background:#2b2b2b;border:0;color:#9a9a9a;font-weight:600;font-size:10px;font-family:inherit;',
      '  padding:2px 6px;cursor:pointer}',
      '.cap-bulk button:first-child{border-radius:4px 0 0 4px}',
      '.cap-bulk button:last-child{border-radius:0 4px 4px 0}',
      '.cap-bulk button:hover{background:#3b3b3b;color:#f0f0f0}',
      '.cap-scope{font-size:10px;color:#6f6f6f;margin:0 0 2px 13px}',
      '.cap-f{display:flex;align-items:center;gap:7px;padding:3px 5px;margin:0 -5px;',
      '  border-radius:5px;cursor:pointer;font-size:11px;color:#b9b9b9}',
      '.cap-f:hover{background:#282828}',
      '.cap-f.on{color:#f0f0f0}',
      '.cap-f input{flex:none;margin:0;width:13px;height:13px;cursor:pointer;accent-color:#4f8fbf}',
      '.cap-ftxt{display:flex;flex-wrap:wrap;align-items:baseline;gap:5px;min-width:0}',
      '.cap-k{font-family:ui-monospace,Menlo,monospace;font-size:10px;color:#7c7c7c;word-break:break-all}',
      '.cap-f.on .cap-k{color:#9d9d9d}',
      '.cap-note{font-size:10px;color:#777;margin-top:5px}',
      '.cap-empty{font-size:11px;color:#8a8a8a;padding:10px 2px;text-align:center}',
      // ── panel controls ──
      // Section header: title, an on/total count, and the all/none pair.
      '.cap-sec{margin:0 0 10px}',
      '.cap-sech{display:flex;align-items:center;gap:6px;margin:0 0 5px}',
      '.cap-sect{font-weight:700;font-size:10px;color:#8ecdf5;text-transform:uppercase;letter-spacing:.5px}',
      '.cap-secn{flex:1;font:600 10px ui-monospace,Menlo,monospace;color:#6f6f6f}',
      // Chips sit on a grid so the columns line up however long the names are.
      '.cap-chips{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}',
      '.cap-chip{box-sizing:border-box;min-width:0;height:22px;padding:0 4px;border-radius:5px;',
      '  border:1px solid transparent;font-weight:700;font-size:9.5px;font-family:inherit;',
      '  letter-spacing:.3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}',
      '.cap-chip:hover{filter:brightness(1.12)}',
      // Muted: an empty outline. No strikethrough — nineteen struck-out names
      // was the loudest thing in the panel, for the state that matters least.
      '.cap-chip.off{background:transparent;border-color:#363636;color:#6a6a6a}',
      '.cap-chip.off:hover{border-color:#555;color:#a8a8a8;filter:none}',
      // Options.
      '.cap-opt{display:flex;align-items:center;gap:7px;padding:3px 0;cursor:pointer;font-size:11px;color:#cfcfcf}',
      '.cap-opt input{margin:0;width:13px;height:13px;cursor:pointer;flex:none;accent-color:#4f8fbf}',
      '.cap-hr{border-top:1px solid #2e2e2e;margin:8px 0}',
      // Export row: one segmented group, and Clear set apart and quieter.
      '.cap-acts{display:flex;gap:6px;margin:0 0 6px}',
      '.cap-seg{flex:1;display:flex;gap:1px;border-radius:6px;overflow:hidden}',
      '.cap-seg button,.cap-clear{border:0;padding:6px 0;font-weight:600;font-size:11px;',
      '  font-family:inherit;cursor:pointer}',
      '.cap-seg button{flex:1;background:#2b2b2b;color:#ddd}',
      '.cap-seg button:hover{background:#383838;color:#fff}',
      '.cap-clear{flex:none;padding:6px 10px;border-radius:6px;background:transparent;',
      '  color:#ef9a9a;box-shadow:inset 0 0 0 1px #5a2a2a}',
      '.cap-clear:hover{background:#4a2222;color:#fff}',
      // Disclosures: Discovered and Fields look and behave the same.
      '.cap-dis{display:flex;align-items:center;gap:8px;width:100%;margin:0 0 4px;padding:7px 9px;',
      '  border:0;border-radius:6px;background:#262626;color:#e6e6e6;font-weight:600;font-size:12px;',
      '  font-family:inherit;text-align:left;cursor:pointer}',
      '.cap-dis:hover{background:#2f2f2f}',
      '.cap-dis-l{flex:1}',
      '.cap-dis-n{font:600 10px ui-monospace,Menlo,monospace;color:#9a9a9a;background:#333;',
      '  border-radius:999px;padding:1px 7px}',
      '.cap-dis-c{color:#777;font-size:10px;width:8px;text-align:center}',
      // Toast floats above the pill instead of reserving an empty line in the panel.
      '.cap-toast{position:absolute;right:0;bottom:100%;margin-bottom:6px;max-width:260px;',
      '  background:#1e1e1e;border-radius:6px;padding:4px 9px;font-size:11px;white-space:nowrap;',
      '  overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(0,0,0,.35);',
      '  opacity:0;transition:opacity .2s;pointer-events:none}'
    ].join('\n');
    root.appendChild(css);
    var wrap = el('div', 'position:relative;font:12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif');
    var pill = el('div', 'display:flex;align-items:center;gap:8px;background:#1e1e1e;color:#eee;' +
      'font-weight:700;font-size:12px;padding:8px 10px;border-radius:999px;' +
      'box-shadow:0 3px 12px rgba(0,0,0,.35);cursor:grab;user-select:none');
    // 'CAP' was short for capture — an internal abbreviation that had leaked into
    // the one part of this script a non-author ever sees. TAGS says what the tool
    // watches without needing to be explained, and it is still short enough to
    // stay out of the way. One constant, so it is one edit to change again.
    pill.appendChild(el('span', 'width:8px;height:8px;border-radius:50%;background:#66bb6a'));
    pill.appendChild(el('span', null, PILL_NAME));
    badgeEl = el('span', 'background:#333;border-radius:999px;padding:2px 7px', '0');
    pill.appendChild(badgeEl);
    // The running version, pushed to the right end of the pill. Only while the
    // panel is open: closed, the pill stays as small as it can be.
    var versionEl = el('span', 'margin-left:auto;display:none;padding-left:8px;' +
      'font:600 10px ui-monospace,Menlo,monospace;color:#8f8f8f', 'v' + VERSION);
    pill.appendChild(versionEl);
    pill.title = 'Tag capture ' + VERSION + ' — utag events, what Tealium sent, and vendor pixels.\n' +
                 'Click to open, drag to move.';
    wrap.appendChild(pill);
    panelEl = el('div', 'display:none;margin-top:8px;background:#1e1e1e;color:#eee;border-radius:10px;' +
      'padding:10px;box-shadow:0 3px 16px rgba(0,0,0,.4);width:280px;max-height:70vh;overflow:auto');
    wrap.appendChild(panelEl);
    // Sources — the two switches. Unticking pauses capture as well as hiding,
    // so beacons stop eating the row budget when you only care about utag calls.
    // ── FILTERS ─────────────────────────────────────────────────────────────
    // One filter surface, not two. The old panel had Sources checkboxes (utag /
    // beacons) sitting above the same chips that already switch VIEW, LINK,
    // BEACON and VISITOR individually — two controls for one job, and the
    // coarse one silently overrode the fine one. The chips win: they cover
    // everything the checkboxes did and they carry counts. __capSources() still
    // works for anyone scripting against it.
    //
    // Chips deliberately carry no hit count. One was tried and removed: the
    // panel only re-rendered while it was open, so the number was frozen at page
    // load until something fired with the panel already up — a count that is
    // wrong most of the time is worse than none. The badge on the pill is the
    // live total, and __capNet() breaks it down.
    var srcWrap = el('div', 'margin:2px 0 0');
    function chipRow(title, pills) {
      var wrapEl = el('div');
      wrapEl.className = 'cap-sec';
      var head = el('div');
      head.className = 'cap-sech';
      var t = el('span', null, title);
      t.className = 'cap-sect';
      t.title = 'Click a chip to pause and hide that row type. Rows already captured ' +
                'come back when you switch it on again.';
      head.appendChild(t);
      // How many of this row's types are capturing, e.g. 3/19. Replaces the
      // sentence that used to sit under the chips and say the same thing.
      var n = el('span');
      n.className = 'cap-secn';
      head.appendChild(n);
      // Two buttons rather than one 'all · none' that toggled on whatever the
      // chips happened to be: clicking the word 'all' could mute the row, which
      // is the opposite of what it says. Same pair, same styling, as the Fields
      // groups below — one gesture to learn for both.
      var bulk = el('div');
      bulk.className = 'cap-bulk';
      [['all', false], ['none', true]].forEach(function (b) {
        var btn = el('button', null, b[0]);
        btn.title = (b[1] ? 'Mute every ' : 'Capture every ') + title.toLowerCase() + ' row type';
        btn.addEventListener('click', function () {
          pills.forEach(function (p) { setPillMuted(p.key, b[1]); });
          renderLegend(); refreshBadge(); refreshFields();
          toast((b[1] ? 'Muted ' : 'Capturing ') + title.toLowerCase());
        });
        bulk.appendChild(btn);
      });
      head.appendChild(bulk);
      wrapEl.appendChild(head);
      var row = el('div');
      row.className = 'cap-chips';
      wrapEl.appendChild(row);
      return { el: wrapEl, row: row, count: n };
    }
    var tealiumRow = chipRow('Tealium', legendPills().slice(0, 4));
    var vendorRow  = chipRow('Vendors', legendPills().slice(4));
    legendEl = el('div', null);
    legendEl.appendChild(tealiumRow.el);
    legendEl.appendChild(vendorRow.el);
    srcWrap.appendChild(legendEl);
    renderLegend = function () {
      tealiumRow.row.textContent = '';
      vendorRow.row.textContent = '';
      var onCount = [0, 0], total = [0, 0];
      legendPills().forEach(function (p, i) {
        var on = pillOn(p.key);
        var r = i < 4 ? 0 : 1;
        total[r]++;
        if (on) onCount[r]++;
        // Muted is the same chip, same place, drained to an outline, so the grid
        // never reflows and a colour never changes meaning.
        var chip = el('button', on
          ? 'background:' + p.colour + ';color:' + textOn(p.colour) +
            (p.ring ? ';border-color:' + lighten(p.colour, 0.55) : '')
          : null, p.tag);
        chip.className = 'cap-chip' + (on ? '' : ' off');
        chip.title = (on ? 'Capturing ' : 'Muted — ') + p.note +
                     (on ? '. Click to mute.' : '. Click to capture again.');
        chip.addEventListener('click', function () {
          setPillMuted(p.key, on);
          renderLegend(); refreshBadge(); refreshFields();
          toast((on ? 'Muted ' : 'Capturing ') + p.tag);
        });
        (i < 4 ? tealiumRow.row : vendorRow.row).appendChild(chip);
      });
      tealiumRow.count.textContent = onCount[0] + '/' + total[0];
      vendorRow.count.textContent  = onCount[1] + '/' + total[1];
    };
    renderLegend();
    // ── OPTIONS ─────────────────────────────────────────────────────────────
    function optionRow(label, get, set, hint) {
      var lab = el('label');
      lab.className = 'cap-opt';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = get();
      cb.addEventListener('change', function () { set(cb.checked); });
      lab.appendChild(cb);
      lab.appendChild(el('span', null, label));
      if (hint) lab.title = hint;
      return { el: lab, cb: cb };
    }
    var discOpt = optionRow('Discover unknown vendors', function () { return sourceOn('disc'); },
      function (v) {
        setSource('disc', v);
        toast(v ? 'Discovering unknown vendors' : 'Discovery paused');
      }, 'Surveys any third-party tracking endpoint not in the catalogue');
    var labOpt = optionRow('Show descriptions column', labelsInline,
      function (v) {
        setLabelsInline(v);
        toast(v ? 'Descriptions on for new events' : 'Descriptions off for new events');
      }, 'Adds what each attribute means as a third column in the console. ' +
         'Applies to events printed from now on; lines already in the console cannot change.');
    renderLabelToggle = function () { labOpt.cb.checked = labelsInline(); };
    var hr1 = el('div');
    hr1.className = 'cap-hr';
    srcWrap.appendChild(hr1);
    srcWrap.appendChild(discOpt.el);
    srcWrap.appendChild(labOpt.el);
    var hr2 = el('div');
    hr2.className = 'cap-hr';
    srcWrap.appendChild(hr2);
    panelEl.appendChild(srcWrap);
    // ── ACTIONS ─────────────────────────────────────────────────────────────
    // Four exports as one compact row rather than four full-width bars: they are
    // the least-used controls in the panel and they were pushing Fields, the
    // most-used one, below the fold.
    // Disclosure button: label, count pill, chevron. Discovered and Fields share
    // it so the two read as the same kind of control.
    function disBtn(label) {
      var b = el('button');
      b.className = 'cap-dis';
      var l = el('span', null, label); l.className = 'cap-dis-l';
      var n = el('span'); n.className = 'cap-dis-n';
      var c = el('span'); c.className = 'cap-dis-c';
      b.appendChild(l); b.appendChild(n); b.appendChild(c);
      b.paint = function (count, open) {
        n.textContent = count == null ? '' : String(count);
        n.style.display = count == null ? 'none' : '';
        c.textContent = open ? '▾' : '▸';
      };
      return b;
    }
    var bFields = disBtn('Fields');
    var bDisc   = disBtn('Discovered');
    bFields.title = 'Choose which attributes the console and the exports show';
    bDisc.title   = 'Third-party tracking endpoints that are not in the catalogue yet';
    // The button carries the count for the same reason Discovered does: how many
    // fields are ticked decides what the console shows, and having to open the
    // picker to find out is how you end up debugging a filter you forgot you set.
    function paintFields() {
      bFields.paint(fieldStats().on, fieldsEl.style.display !== 'none');
    }
    renderFieldsButton = paintFields;
    var actions = el('div');
    actions.className = 'cap-acts';
    var seg = el('div');
    seg.className = 'cap-seg';
    var bCopy  = el('button', null, 'Copy');
    var bJSON  = el('button', null, 'JSON');
    var bCSV   = el('button', null, 'CSV');
    var bClear = el('button', null, 'Clear');
    bClear.className = 'cap-clear';
    bCopy.title  = 'Copy the visible captures as JSON';
    bJSON.title  = 'Download the visible captures as JSON';
    bCSV.title   = 'Download the visible captures as CSV';
    bClear.title = 'Delete every stored capture';
    [bCopy, bJSON, bCSV].forEach(function (b) { seg.appendChild(b); });
    actions.appendChild(seg);
    actions.appendChild(bClear);
    toastEl = el('div');
    toastEl.className = 'cap-toast';
    // No top padding: the sticky search bar supplies its own, and a gap here
    // would be a strip the bar cannot cover when the list scrolls under it.
    fieldsEl = el('div', 'display:none;border-top:1px solid #333;margin-top:8px');
    discEl = el('div', 'display:none;border-top:1px solid #333;margin:4px 0 8px;padding-top:4px');
    // ── ORDER ───────────────────────────────────────────────────────────────
    // Each disclosure sits DIRECTLY above the thing it opens. They used to be
    // two buttons stacked at the top with both bodies far below, past the export
    // row, so opening Fields expanded a region nowhere near the button that did
    // it — and with Discovered open too, whichever you clicked, the other one's
    // content is what appeared under your cursor.
    //
    // Fields goes last because it is the tall one: a picker that pushes four
    // hundred rows into the middle of the panel buries every control under it,
    // whereas at the bottom it simply extends downwards and the panel scrolls.
    //
    // The export row comes first now, so the two disclosures sit together at
    // the bottom: Discovered opens between them, Fields opens last and extends
    // the panel downwards.
    panelEl.appendChild(actions);
    panelEl.appendChild(bDisc);
    panelEl.appendChild(discEl);
    panelEl.appendChild(bFields);
    panelEl.appendChild(fieldsEl);
    wrap.appendChild(toastEl);
    function paintDisc() {
      var n = Object.keys(discAll()).length;
      bDisc.paint(n || null, discEl.style.display !== 'none');
    }
    // ONE open at a time. Both are tall, and two open at once is a panel you can
    // only navigate by scrolling past whichever you were not looking at.
    function setDisclosures(which) {
      fieldsEl.style.display = which === 'fields' ? 'block' : 'none';
      discEl.style.display   = which === 'disc'   ? 'block' : 'none';
      paintFields();
      paintDisc();
    }
    // Scrolls the button to the top of the panel so its body is the thing in
    // view. Measured from rects rather than offsetTop: offsetParent is the host,
    // which sits outside the shadow root, so offsetTop is not answerable here.
    function reveal(btn) {
      try {
        panelEl.scrollTop += btn.getBoundingClientRect().top -
                             panelEl.getBoundingClientRect().top - 4;
      } catch (e) {}
    }
    paintFields();
    bFields.addEventListener('click', function () {
      var open = fieldsEl.style.display === 'none';
      setDisclosures(open ? 'fields' : null);
      if (open) {
        renderFields();
        reveal(bFields);
        // Straight into the search box: the picker exists to answer "where is
        // <key>", and typing is a faster answer than scrolling for it.
        try { fieldsUI.q.focus(); } catch (e) {}
      }
    });
    paintDisc();
    bDisc.addEventListener('click', function () {
      var open = discEl.style.display === 'none';
      if (open) renderDiscovered();
      setDisclosures(open ? 'disc' : null);
      if (open) reveal(bDisc);
    });
    bCopy.addEventListener('click', function () {
      var n = load().length;
      copy(toJSON(), function (ok) { toast(ok ? 'Copied ' + n + ' events' : 'Copy failed', ok); });
    });
    bJSON.addEventListener('click', function () {
      download(toJSON(), 'tealium-capture-' + stamp() + '.json', 'application/json');
      toast('Downloaded ' + load().length + ' events');
    });
    bCSV.addEventListener('click', function () {
      download(toCSV(), 'tealium-capture-' + stamp() + '.csv', 'text/csv');
      toast('Downloaded ' + load().length + ' events');
    });
    bClear.addEventListener('click', function () {
      try { localStorage.removeItem(STORE_KEY); } catch (e) {}
      refreshBadge(); toast('Cleared');
    });
    root.appendChild(wrap);
    refreshBadge();
    // Click anywhere outside the widget (or press Escape) to close.
    // composedPath() is used because the widget lives in a shadow root, so
    // e.target from outside reports the host, never the inner element.
    // The one place the panel opens or closes, so the version on the pill can
    // never be out of step with it.
    function setPanelOpen(open) {
      panelEl.style.display = open ? 'block' : 'none';
      versionEl.style.display = open ? '' : 'none';
    }
    function closePanel() {
      setPanelOpen(false);
      setDisclosures(null);
    }
    function isOutside(e) {
      var path = (e.composedPath && e.composedPath()) || [];
      if (path.indexOf(hostEl) >= 0) return false;
      return !(hostEl.contains && hostEl.contains(e.target));
    }
    ['mousedown', 'touchstart'].forEach(function (ev) {
      window.addEventListener(ev, function (e) {
        if (panelEl.style.display === 'none') return;
        if (isOutside(e)) closePanel();
      }, true);
    });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panelEl.style.display !== 'none') closePanel();
    }, true);
    // Drag to reposition; a click without movement toggles the panel.
    var dragging = false, moved = false, sx = 0, sy = 0, sr = 0, sb = 0;
    pill.addEventListener('mousedown', function (e) {
      dragging = true; moved = false;
      sx = e.clientX; sy = e.clientY;
      sr = parseInt(hostEl.style.right, 10) || 16;
      sb = parseInt(hostEl.style.bottom, 10) || 16;
      pill.style.cursor = 'grabbing';
      e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var dx = sx - e.clientX, dy = sy - e.clientY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      hostEl.style.right = Math.max(0, sr + dx) + 'px';
      hostEl.style.bottom = Math.max(0, sb + dy) + 'px';
    }, true);
    window.addEventListener('mouseup', function () {
      if (!dragging) return;
      dragging = false;
      pill.style.cursor = 'grab';
      if (moved) {
        lsSet(UI_KEY, { right: parseInt(hostEl.style.right, 10), bottom: parseInt(hostEl.style.bottom, 10) });
      } else {
        setPanelOpen(panelEl.style.display === 'none');
      }
    }, true);
  }
  // Sites that hydrate or client-side route can replace the contents of <body>,
  // which silently detaches our host node. Nothing in the widget's own lifecycle
  // would notice, so the pill would simply be gone until the next reload. Check
  // that it is still attached and put it back if not.
  function watchdog() {
    setInterval(function () {
      try {
        if (!document.body) return;
        if (!hostEl) { buildUI(); return; }
        if (hostEl.isConnected === false || !document.body.contains(hostEl)) {
          document.body.appendChild(hostEl);
        }
      } catch (e) {}
    }, 2000);
  }
  function init() {
    runMigrations();
    buildUI();
    if (hostEl) console.log('%c[CAP] panel ready', 'color:#66bb6a');
    setTimeout(recoverInitialView, 800);
  }
  // Both of these must be in place before utag.js runs, hence @run-at
  // document-start. The observer is created second so the wrappers get first
  // sight of anything they can describe more fully than a resource entry can.
  runMigrations();   // before the first capture prints, not just at init
  installNetHooks();
  installPerf();
  watchClicks();   // before init: clicks must be seen even if the UI never builds
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  // Belt and braces. init() is idempotent, so a second call costs nothing, and
  // this covers a DOMContentLoaded we somehow never receive.
  setTimeout(init, 1500);
  watchdog();
  // ───────────────────────────────────────────────────────────────────────────
  // Console helpers
  // ───────────────────────────────────────────────────────────────────────────
  window.__capDump = function () {
    console.table(visibleRows().map(function (r) {
      return {
        time: r._time, kind: r._kind, type: r._type,
        endpoint: r._net ? r._net.endpoint : '',
        status: r._net && r._net.status != null ? r._net.status : '',
        page_category: r.data.page_category,
        interaction_id: r.data.interaction_id,
        dom_interaction_id: r._dom && r._dom.analytics ? r._dom.analytics.interaction_id : '',
        mismatch: (r._dom && r._dom.mismatch) || (r._net && r._net.missing) ? '⚠' : '',
        element_text: r.data.element_text,
        listing_id: r.data['odp.listing_id_short'] || r.data['odp.listing_id'],
        reddit_event: r.data['reddit.event_name'],
        path: r._path
      };
    }));
    return toJSON();
  };
  // Beacons only, with the wire facts and what the utag payload lost on the way.
  window.__capNet = function () {
    var rows = visibleRows().filter(function (r) { return r._kind === 'net'; });
    console.table(rows.map(function (r) {
      var n = r._net || {};
      return {
        time: r._time, endpoint: n.endpoint, fired_by: n.fired_by || '',
        method: n.method, transport: n.transport,
        status: n.status != null ? n.status : '', ms: n.duration_ms != null ? n.duration_ms : '',
        bytes: n.bytes_out || '', event: n.event,
        profile: [n.account, n.profile, n.env].filter(Boolean).join('/'),
        datasource: n.datasource, params: r._fields, link: n.link || '',
        from: n.paired ? n.paired.time : '',
        not_sent: n.missing ? n.missing.join(', ') : (n.missing_total ? n.missing_total + ' attrs' : '')
      };
    }));
    return rows;
  };
  // __capSources()                  -> current state
  // __capSources(true, false)       -> utag on, beacons off
  // __capSources(true, true, false) -> discovery off
  window.__capSources = function (udo, net, disc) {
    if (arguments.length) {
      setSource('udo', !!udo);
      setSource('net', arguments.length > 1 ? !!net : sources().net !== false);
      setSource('disc', arguments.length > 2 ? !!disc : sources().disc !== false);
      refreshBadge();
    }
    var s = sources();
    console.log('%c[CAP] sources%c  utag ' + (s.udo !== false ? 'on' : 'OFF') +
      '  ·  beacons ' + (s.net !== false ? 'on' : 'OFF') +
      '  ·  discovery ' + (s.disc !== false ? 'on' : 'OFF'),
      'background:#66bb6a;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    return s;
  };
  // The survey of everything that is NOT in the catalogue. One line per
  // endpoint, not per hit — see the DISCOVERY block for why.
  window.__capDiscovered = function () {
    var list = discSorted();
    if (!list.length) {
      console.log('%c[CAP] nothing discovered yet%c  browse the site with discovery on',
        'color:#8d6e63;font-weight:bold', 'color:#999');
      return list;
    }
    console.table(list.map(function (d) {
      return {
        endpoint: d.host + d.path, hits: d.count,
        fired_by: d.origin === 'tealium:via' ? 'Tealium → ' + d.script
                : d.origin === 'tealium:direct' ? 'Tealium (direct)'
                : d.origin === 'page' ? 'page — ' + d.script : 'unknown',
        why: d.why.join(', '),
        transport: Object.keys(d.transports).join('/'),
        params: (d.params || []).slice(0, 12).join(' '),
        first: d.first_seen, last: d.last_seen
      };
    }));
    console.log('%c[CAP] %c' + list.length + ' undocumented endpoint' + (list.length === 1 ? '' : 's') +
      '. Sample URLs are on the returned objects; promote anything real to NET_ENDPOINTS.',
      'background:#8d6e63;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    return list;
  };
  // __capExplain()        -> every vendor's parameter reference
  // __capExplain('ga4')   -> just GA4 (matches group id, name or endpoint)
  // The console cannot show a tooltip on logged text, so this is the substitute:
  // look a parameter up once here instead of carrying its explanation on every
  // row of every hit.
  window.__capExplain = function (which) {
    var gs = explainGroups(which);
    if (!gs.length) {
      console.log('%c[CAP] no vendor group matches "' + which + '"%c  try: ' +
        groups().filter(function (g) { return !!g.scope; })
          .map(function (g) { return g.id; }).join(', '),
        'color:#e53935;font-weight:bold', 'color:#999');
      return [];
    }
    var out = [];
    gs.forEach(function (g) {
      console.log('%c' + g.name, 'color:#8ecdf5;font-weight:bold');
      var rows = g.keys.map(function (k) {
        var r = { parameter: k, means: labelFor(g, k) || '—' };
        out.push({ group: g.id, parameter: k, means: r.means });
        return r;
      });
      console.table(rows);
    });
    console.log('%c[CAP] %c' + out.length + ' parameters across ' + gs.length + ' group' +
      (gs.length === 1 ? '' : 's') + '.  __capLabels(true) puts these back on every row.',
      'background:#8d6e63;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    return out;
  };
  // Lists every catalogue label that will not fit the console's label column, so
  // an over-long one is caught here rather than by noticing a cut-off word on a
  // live capture. Returns [] when the catalogue is clean.
  window.__capLabelAudit = function () {
    var out = [];
    groups().forEach(function (g) {
      if (!g.labels) return;
      Object.keys(g.labels).forEach(function (k) {
        var v = String(g.labels[k] == null ? '' : g.labels[k]);
        if (v.length > COL_LABEL) {
          out.push({ group: g.id || '(unscoped)', parameter: k, length: v.length, label: v });
        }
      });
    });
    if (!out.length) {
      console.log('%c[CAP] %cevery label fits ' + COL_LABEL + ' characters.',
        'background:#2e7d32;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold',
        'color:#999');
    } else {
      console.log('%c[CAP] %c' + out.length + ' label' + (out.length === 1 ? '' : 's') +
        ' longer than ' + COL_LABEL + ' characters — each is cut with an ellipsis.',
        'background:#e53935;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold',
        'color:#999');
      console.table(out);
    }
    return out;
  };
  // __capLabels()      -> current state
  // __capLabels(true)  -> explanations back as a third column on every row
  window.__capLabels = function (on) {
    if (arguments.length) {
      setLabelsInline(!!on);
      if (typeof renderLabelToggle === 'function') renderLabelToggle();
    }
    var v = labelsInline();
    console.log('%c[CAP] inline explanations ' + (v ? 'ON' : 'off') + '%c  ' +
      (v ? 'a third column on every row' : 'use __capExplain() for the reference'),
      'background:#8d6e63;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    return v;
  };
  // __capMute()                 -> what is muted right now
  // __capMute('fb/tr')          -> mute Meta
  // __capMute('fb/tr', false)   -> capture Meta again
  // __capMute(null)             -> unmute everything
  // Keys are the legend chips: view, link, beacon, visitor, and the vendor
  // endpoint ids (fb/tr, rp.gif, ga4, ga/ua, gads, uet, clarity, awin, gtm).
  window.__capMute = function (key, muted) {
    if (arguments.length && key === null) {
      lsSet(PILLS_KEY, []);
      renderLegend(); refreshBadge(); refreshFields();
      console.log('%c[CAP] all row types capturing', 'color:#66bb6a;font-weight:bold');
      return [];
    }
    if (arguments.length) {
      var known = legendPills().map(function (p) { return p.key; });
      if (known.indexOf(key) < 0) {
        console.log('%c[CAP] unknown row type "' + key + '"%c  try one of: ' + known.join(', '),
          'color:#e53935;font-weight:bold', 'color:#999');
        return mutedPills();
      }
      setPillMuted(key, arguments.length > 1 ? !!muted : true);
      renderLegend(); refreshBadge(); refreshFields();
    }
    var m = mutedPills();
    console.log('%c[CAP] muted%c  ' + (m.length ? m.join(', ') : 'nothing — capturing everything'),
      'background:#8d6e63;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    return m;
  };
  // Which container fired what, and — the point of it — which vendors are being
  // fired by MORE THAN ONE. That is the double-counting case, and nothing else
  // in the stack reports it.
  window.__capContainers = function () {
    var rows = visibleRows().filter(function (r) { return r._kind === 'net'; });
    var byVendor = {}, byContainer = {};
    rows.forEach(function (r) {
      var n = r._net || {};
      var who = n.fired_by || 'unknown';
      var what = n.endpoint + (n.vendor ? '  (' + n.vendor + ')' : '');
      byContainer[who] = (byContainer[who] || 0) + 1;
      (byVendor[what] = byVendor[what] || {})[who] = (byVendor[what][who] || 0) + 1;
    });
    console.log('%c[CAP] hits by container%c',
      'background:#8d6e63;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold', 'color:#999');
    console.table(Object.keys(byContainer).sort(function (a, b) { return byContainer[b] - byContainer[a]; })
      .map(function (k) { return { container: k, hits: byContainer[k] }; }));
    var shared = Object.keys(byVendor).filter(function (v) { return Object.keys(byVendor[v]).length > 1; });
    console.table(Object.keys(byVendor).sort().map(function (v) {
      var o = { endpoint: v };
      Object.keys(byVendor[v]).forEach(function (c) { o[c] = byVendor[v][c]; });
      return o;
    }));
    if (shared.length) {
      console.log('%c⚠ fired by more than one container: ' + shared.join(', ') +
        '\n  Same vendor, two tag managers — check for duplicate conversions and for ' +
        'the two disagreeing about consent.', 'color:#e53935;font-weight:bold');
    }
    var conflicts = rows.filter(function (r) { return (r._net || {}).fired_by_conflict; });
    if (conflicts.length) {
      console.log('%c⚠ ' + conflicts.length + ' hit(s) where the stack and the payload disagree about who fired them',
        'color:#e53935;font-weight:bold');
    }
    return { byContainer: byContainer, byVendor: byVendor, shared: shared };
  };
  window.__capDiscoveredClear = function () {
    discMap = {}; discDirty = true; discFlush();
    if (discEl && discEl.style.display !== 'none') renderDiscovered();
    console.log('%c[CAP] discovery cleared', 'color:#8d6e63');
  };
  // Force the pill back: tears down whatever is there, forgets the stored drag
  // position, and rebuilds at the default corner. First thing to try if the pill
  // is missing — captures are unaffected either way, they are in localStorage.
  window.__capPanel = function () {
    try { if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl); } catch (e) {}
    hostEl = badgeEl = panelEl = toastEl = fieldsEl = discEl = legendEl = null;
    try { localStorage.removeItem(UI_KEY); } catch (e) {}
    buildUI();
    console.log('%c[CAP] panel ' + (hostEl ? 'rebuilt bottom-right' : 'could NOT be built'),
      'color:' + (hostEl ? '#66bb6a' : '#e53935') + ';font-weight:bold');
    return !!hostEl;
  };
  window.__capCSV = toCSV;
  window.__capClear = function () {
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
    refreshBadge();
    console.log('%c[CAP] cleared', 'color:#66bb6a');
  };
  window.__capResetFields = function () {
    lsSet(FIELDS_KEY, DEFAULT_ON.slice());
    try { localStorage.removeItem(CUSTOM_KEY); } catch (e) {}
    if (fieldsEl && fieldsEl.style.display !== 'none') renderFields();
    console.log('%c[CAP] fields reset to defaults', 'color:#66bb6a');
  };
  console.log(
    '%c[CAP] armed%c  utag + beacons + discovery · panel bottom-right · __capDump() · __capNet() · ' +
    '__capDiscovered() · __capContainers() · __capExplain() · __capMute() · __capCSV()',
    'background:#66bb6a;color:#fff;padding:1px 6px;border-radius:3px;font-weight:bold',
    'color:#999'
  );
})();
// Note on 'ut.event': in captured payloads it reads "view" even on link events,
// because it reflects the last page view rather than the current track type.
// Use the _type column instead.