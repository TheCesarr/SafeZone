from routers.moderation import clean_words, normalize_text, _compile


def matches(words, text):
    pattern = _compile(clean_words(words))
    return bool(pattern and pattern.search(normalize_text(text)))


def test_turkish_case_folding():
    assert normalize_text("IŞIK İstanbul ılık") == "işik istanbul ilik"


def test_whole_word_by_default():
    assert matches(["yasak"], "bu YASAK bir söz")
    assert not matches(["yasak"], "yasaklı değil")
    assert not matches(["yasak"], "kayasak")


def test_star_matches_prefix():
    assert matches(["reklam*"], "REKLAMCILIK yapma")
    assert not matches(["reklam*"], "areklam")


def test_phrases_allow_extra_spaces():
    assert matches(["kötü söz"], "bu  KÖTÜ   SÖZ  işte")


def test_clean_words_drops_junk_and_duplicates():
    assert clean_words(["yasak", " Yasak ", "x", "", 5, "a*", "reklam*", "REKLAM*"]) == ["yasak", "reklam*"]


def test_regex_characters_are_literal():
    assert matches(["a.b"], "a.b")
    assert not matches(["a.b"], "axb")
