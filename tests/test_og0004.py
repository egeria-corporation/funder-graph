"""OG-0004: SORT_NAME-only exact hits and GOV-status recipients must not resolve to a chapter."""

from dataclasses import replace

from funder_graph.resolve.match import DEFAULT_OPTIONS, LEGACY, Candidate, Recipient, resolve_one


def _acm(**kw):
    base = dict(
        ein="222764358",
        name="ASSOCIATION FOR COMPUTING MACHINERY",
        sort_name="UNIVERSITY OF WASHINGTON",
        name_normalized="ASSN FOR COMPUTING MACHINERY",
        sort_name_normalized="UNIV OF WASHINGTON",
        city="SEATTLE",
        state="WA",
        zip5="98195",
        subsection="03",
        ntee_cd=None,
        sim=1.0,
        group_exemption="1931",
        affiliation="9",
    )
    base.update(kw)
    return Candidate(**base)


UW = Recipient(
    name_normalized="UNIV OF WASHINGTON",
    name_raw="UNIVERSITY OF WASHINGTON",
    city="SEATTLE",
    state="WA",
    zip5="98195",
)


def test_subordinate_sort_name_is_not_a_match():
    assert resolve_one(UW, [_acm()]).ein is None


def test_independent_sort_name_still_counts_one_tier_down():
    r = resolve_one(UW, [_acm(group_exemption="0000", affiliation="3")])
    assert r.ein == "222764358" and r.tier == "C" and r.method.endswith("+sortname_downgraded")
    assert r.confidence <= 0.89


def test_legacy_options_reproduce_the_bug():
    r = resolve_one(UW, [_acm()], opts=LEGACY)
    assert (r.ein, r.tier, r.confidence) == ("222764358", "B", 0.92)


def test_legal_name_exact_still_tier_b():
    c = _acm(
        ein="910523681",
        name="UNIVERSITY OF WASHINGTON",
        name_normalized="UNIV OF WASHINGTON",
        sort_name=None,
        sort_name_normalized=None,
        group_exemption="0000",
        affiliation="3",
    )
    r = resolve_one(UW, [c])
    assert (r.tier, r.method) == ("B", "name_zip5_state_exact")


def test_gov_status_recipient_is_not_resolved():
    assert (
        resolve_one(
            Recipient(
                name_normalized="UNIV OF WASHINGTON",
                state="WA",
                zip5="98195",
                recipient_type="government",
            ),
            [_acm()],
        ).ein
        is None
    )


def test_gov_recipient_keeps_reported_ein():
    r = resolve_one(
        Recipient(
            name_normalized="UNIV OF WASHINGTON",
            state="WA",
            ein_reported="91-6001537",
            recipient_type="government",
        ),
        [_acm()],
    )
    assert r.ein == "916001537" and r.tier == "A"


def test_chapter_jw_ignores_sort_name():
    # JW 0.97 came from SORT_NAME; against the legal name it is 0.5: no match for a chapter.
    near = Recipient(name_normalized="UNIV OF WASHINGTN", city="SEATTLE", state="WA", zip5="98195")
    assert resolve_one(near, [_acm(sim=0.97, sim_legal=0.5)]).ein is None
    standalone = _acm(sim=0.97, sim_legal=0.5, group_exemption="0000", affiliation="3")
    assert resolve_one(near, [standalone]).method == "name_jw_zip5"


def test_host_label_blocks_standalone_care_of_org():
    # SJSU: chapters carry SORT_NAME "SAN JOSE STATE UNIVERSITY"; a standalone association filed
    # in care of the university must not inherit the name once the chapters are refused.
    r = Recipient(name_normalized="SAN JOSE STATE UNIV", state="CA", zip5="95192")
    chapter = _acm(
        name="PSI CHI",
        name_normalized="PSI CHI",
        sort_name="SAN JOSE STATE UNIVERSITY",
        sort_name_normalized="SAN JOSE STATE UNIV",
        state="CA",
        zip5="95192",
        ein="521276058",
    )
    care_of = _acm(
        name="SOUTHWESTERN ANTHROPOLOGICAL ASSOCIATION",
        name_normalized="SOUTHWESTERN ANTHROPOLOGICAL ASSN",
        sort_name="SAN JOSE STATE UNIV",
        sort_name_normalized="SAN JOSE STATE UNIV",
        state="CA",
        zip5="95192",
        ein="953276039",
        group_exemption="0000",
        affiliation="3",
    )
    assert resolve_one(r, [chapter, care_of]).method == "host_institution_label"


def test_gov_recipient_resolves_on_its_own_legal_name_only():
    gov = Recipient(
        name_normalized="REGENTS OF THE UNIV OF MICHIGAN",
        state="MI",
        zip5="48109",
        recipient_type="government",
    )
    own = _acm(
        ein="386006309",
        name="REGENTS OF THE UNIVERSITY OF MICHIGAN",
        name_normalized="REGENTS OF THE UNIV OF MICHIGAN",
        sort_name=None,
        sort_name_normalized=None,
        state="MI",
        zip5="48109",
        group_exemption="0000",
        affiliation="3",
    )
    assert resolve_one(gov, [own], opts=replace(DEFAULT_OPTIONS, gov_exact_legal=False)).ein is None
    opt = DEFAULT_OPTIONS
    assert resolve_one(gov, [own]).ein == "386006309"
    r = resolve_one(gov, [own], opts=opt)
    assert r.ein == "386006309" and r.method.endswith("+government_legal_name")
    fuzzy = Recipient(
        name_normalized="REGENTS OF THE UNIV OF MICHIGN",
        state="MI",
        zip5="48109",
        recipient_type="government",
    )
    assert resolve_one(fuzzy, [own], opts=opt).method == "recipient_type_government"


def test_chapter_whose_sort_name_is_its_own_name_still_matches_one_tier_down():
    r = Recipient(name_normalized="COLUMBIA GROVE COVENANT CHURCH", state="WA", zip5="98801")
    own = _acm(
        ein="432017701",
        name="COLUMBIA GROVE COVENANT CHURCH WENATCHEE WA",
        name_normalized="COLUMBIA GROVE COVENANT CHURCH WENATCHEE WA",
        sort_name="COLUMBIA GROVE COVENANT CHURCH",
        sort_name_normalized="COLUMBIA GROVE COVENANT CHURCH",
        state="WA",
        zip5="98801",
        sim=1.0,
        sim_legal=0.94,
    )
    x = resolve_one(r, [own])
    assert x.ein == "432017701" and x.tier == "C" and x.method.endswith("+sortname_downgraded")
