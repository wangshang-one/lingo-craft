// A small generated JMdict file for tests (0084): five entries covering kanji and
// kana forms, priorities, restrictions, inherited parts of speech and an example.
const DOCTYPE = `<!DOCTYPE JMdict [
<!ELEMENT JMdict (entry*)>
<!ENTITY v1 "Ichidan verb">
<!ENTITY vt "transitive verb">
<!ENTITY n "noun (common) (futsuumeishi)">
<!ENTITY uk "word usually written using kana alone">
<!ENTITY exp "expressions (phrases, clauses, etc.)">
]>
<!-- JMdict created: 2026-11-13 -->`

export const ENTRIES = `
<entry><ent_seq>1358280</ent_seq>
<k_ele><keb>食べる</keb><ke_pri>ichi1</ke_pri></k_ele>
<k_ele><keb>喰べる</keb></k_ele>
<r_ele><reb>たべる</reb><re_pri>ichi1</re_pri></r_ele>
<sense><pos>&v1;</pos><pos>&vt;</pos><gloss>to eat</gloss>
<example><ex_srce exsrc_type="tat">1</ex_srce><ex_text>食べる</ex_text><ex_sent xml:lang="jpn">ご飯を食べる。</ex_sent><ex_sent xml:lang="eng">I eat rice.</ex_sent></example></sense>
<sense><gloss>to live on (e.g. a salary)</gloss></sense>
</entry>
<entry><ent_seq>1358300</ent_seq>
<k_ele><keb>食べ物</keb><ke_pri>news1</ke_pri></k_ele>
<r_ele><reb>たべもの</reb></r_ele>
<sense><pos>&n;</pos><gloss>food</gloss></sense>
</entry>
<entry><ent_seq>1358310</ent_seq>
<k_ele><keb>食べ放題</keb></k_ele>
<r_ele><reb>たべほうだい</reb></r_ele>
<sense><pos>&n;</pos><gloss>all-you-can-eat</gloss></sense>
</entry>
<entry><ent_seq>1080000</ent_seq>
<r_ele><reb>テレビ</reb><re_pri>gai1</re_pri></r_ele>
<sense><pos>&n;</pos><gloss>television</gloss><gloss>TV</gloss></sense>
</entry>
<entry><ent_seq>1010000</ent_seq>
<k_ele><keb>生</keb></k_ele>
<r_ele><reb>なま</reb><re_restr>生</re_restr></r_ele>
<r_ele><reb>き</reb></r_ele>
<sense><stagr>なま</stagr><pos>&n;</pos><gloss>raw</gloss></sense>
<sense><stagr>き</stagr><misc>&uk;</misc><gloss>pure</gloss></sense>
</entry>`

export const jmdictXml = (entries = ENTRIES) => `<?xml version="1.0" encoding="UTF-8"?>
${DOCTYPE}
<JMdict>${entries}</JMdict>`
