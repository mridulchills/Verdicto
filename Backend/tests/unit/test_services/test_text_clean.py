"""clean_segment: display-time cleaning of OCR / page-header artefacts in stored case text."""
from app.core.text_clean import clean_segment


def test_empty_and_none():
    assert clean_segment(None) == ""
    assert clean_segment("") == ""


def test_scr_page_header_removed():
    raw = ("as per the amended provision of sub-section (6A) of H 285 286 SUPREME COURT REPORTS "
           "[2017] 10 S.C.R. A Section 11 of the Act, the court shall decide.")
    out = clean_segment(raw)
    assert "SUPREME COURT" not in out and "S.C.R" not in out
    assert out == "as per the amended provision of sub-section (6A) of Section 11 of the Act, the court shall decide."


def test_header_split_across_lines():
    raw = "had purchased portions\n\n360 SUPREME COURT REPORTS [2023] 1 S.C.R.\nA purchased land by sale deeds."
    out = clean_segment(raw)
    assert "SUPREME COURT" not in out
    assert out == "had purchased portions purchased land by sale deeds."


def test_column_references_removed_even_unclosed():
    raw = "the conclusion follows [299-H; 300-A-B; 301- D D-EJ conclusion on fraud was upheld."
    out = clean_segment(raw)
    assert "[299" not in out and "300-A-B" not in out
    assert out.endswith("conclusion on fraud was upheld.")
    assert clean_segment("see [12-A] and [2017] 10 SCC 1") == "see and [2017] 10 SCC 1"


def test_bare_column_letters_and_page_numbers():
    raw = ("The plaintiff was not in constructive possession of the property\nE\nwas not entitled.\n"
           "638\n\nUNION OF INDIA & ORS. v. ASHISH AGARWAL 639\nThus, the judgments stand.")
    out = clean_segment(raw)
    assert out == "The plaintiff was not in constructive possession of the property was not entitled. Thus, the judgments stand."


def test_inline_column_letter_at_line_edges():
    assert clean_segment("had not been able to D\ndischarge the burden") == "had not been able to discharge the burden"
    assert clean_segment("no reason for the High Court to\nF doubt the same") == "no reason for the High Court to doubt the same"
    assert clean_segment("D On appeal, held: it is valid.") == "On appeal, held: it is valid."


def test_real_legal_text_is_kept():
    for keep in ("As per Schedule B\nof the Act, tax is due.",
                 "A provision that gives discretion to the Court is valid.",
                 "Held: Part D\nof the scheme applies, in Section 11 of the Act.",
                 "Writ Petition (C) No. 494 of 2012; Rule 3(3) was struck down."):
        assert clean_segment(keep) == " ".join(keep.split())


def test_ocr_fixes():
    assert clean_segment("of Section ll provides") == "of Section 11 provides"
    assert clean_segment("allegations off raud were made") == "allegations of fraud were made"
    assert "ll" in clean_segment("the bill will be allowed")  # no false positives in words


def test_whitespace_collapsed():
    assert clean_segment("a  b\n\n\n c\t d ,") == "a b c d,"


def test_truncates_at_sentence_boundary_not_mid_word():
    text = ("The High Court held that the arbitration agreement binds the group company. "
            "It further observed that consent may be implied from conduct of the parties in the High Court proceedings")
    out = clean_segment(text, 120)
    assert out == "The High Court held that the arbitration agreement binds the group company.…"
    assert "Cour" not in out.replace("Court", "")


def test_truncation_skips_abbreviation_periods():
    text = "Appellants convicted u/s. 302 r/w s. 34 of the IPC and sentenced to life imprisonment by the trial court below."
    out = clean_segment(text, 40)
    assert not out.endswith("u/s.…") and out.endswith("…")


def test_truncates_at_word_boundary_without_sentence_end():
    out = clean_segment("word " * 100, 33)
    assert out.endswith("…") and not out.endswith(" …") and len(out) <= 34
    assert clean_segment("short text.", 50) == "short text."


def test_header_after_truncation_window_does_not_leak():
    pad = "x " * 400
    out = clean_segment(pad + "UNION OF INDIA & ORS. v. ASHISH AGARWAL 639\nend.", 300)
    assert "ASHISH" not in out


def test_truncation_skips_u_ss_abbreviation():
    out = clean_segment("The court may interfere u/ss. 8 and 11 only in narrow cases. Beyond that it may not go further at all.", 70)
    assert out == "The court may interfere u/ss. 8 and 11 only in narrow cases.…"
