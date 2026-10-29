"""OG-0004: SORT_NAME-only exact hits and GOV-status recipients must not resolve to a chapter."""
from funder_graph.resolve.match import Candidate, Recipient, resolve_one


def _acm(**kw):
    base = dict(ein="222764358", name="ASSOCIATION FOR COMPUTING MACHINERY",
                sort_name="UNIVERSITY OF WASHINGTON",
                name_normalized="ASSN FOR COMPUTING MACHINERY",
                sort_name_normalized="UNIV OF WASHINGTON", city="SEATTLE", state="WA",
                zip5="98195", subsection="03", ntee_cd=None, sim=1.0,
                group_exemption="1931", affiliation="9")
    base.update(kw)
    return Candidate(**base)


UW = Recipient(name_normalized="UNIV OF WASHINGTON", name_raw="UNIVERSITY OF WASHINGTON",
               city="SEATTLE", state="WA", zip5="98195")


def test_subordinate_sort_name_is_not_a_match():
    assert resolve_one(UW, [_acm()]).ein is None


def test_independent_sort_name_still_counts():
    r = resolve_one(UW, [_acm(group_exemption="0000", affiliation="3")])
    assert r.tier == "B"


def test_legal_name_exact_still_tier_b():
    c = _acm(ein="910523681", name="UNIVERSITY OF WASHINGTON", name_normalized="UNIV OF WASHINGTON",
             sort_name=None, sort_name_normalized=None, group_exemption="0000", affiliation="3")
    r = resolve_one(UW, [c])
    assert (r.tier, r.method) == ("B", "name_zip5_state_exact")


def test_gov_status_recipient_is_not_resolved():
    assert resolve_one(Recipient(name_normalized="UNIV OF WASHINGTON", state="WA", zip5="98195",
                                 recipient_type="government"), [_acm()]).ein is None
