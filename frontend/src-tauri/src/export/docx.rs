//! Turns the Markdown of a meeting export into a Word (.docx) file.
//!
//! Handles the Markdown that summaries and exports use: headings, paragraphs,
//! bullet and numbered lists, tables, quotes, code blocks and bold, italic and
//! code text. Links keep their text. Anything else is written as plain text.

use std::io::{Cursor, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[derive(Debug, Clone, PartialEq)]
enum Block {
    Heading(u8, String),
    Paragraph(String),
    ListItem {
        level: u8,
        marker: String,
        text: String,
    },
    Quote(String),
    Code(String),
    Table(Vec<Vec<String>>),
    Rule,
}

#[derive(Debug, Clone, PartialEq)]
struct Run {
    text: String,
    bold: bool,
    italic: bool,
    code: bool,
}

/// Builds a .docx file from Markdown. `title` becomes the document title in
/// the file's properties.
pub fn markdown_to_docx(markdown: &str, title: &str) -> Result<Vec<u8>, String> {
    let body: String = parse_blocks(markdown).iter().map(block_xml).collect();
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>"#,
        body
    );
    let core = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{}</dc:title></cp:coreProperties>"#,
        escape(title)
    );

    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let files: [(&str, &str); 6] = [
        ("[Content_Types].xml", CONTENT_TYPES),
        ("_rels/.rels", ROOT_RELS),
        ("docProps/core.xml", &core),
        ("word/_rels/document.xml.rels", DOCUMENT_RELS),
        ("word/styles.xml", STYLES),
        ("word/document.xml", &document),
    ];
    for (name, content) in files {
        zip.start_file(name, options)
            .map_err(|e| format!("Couldn't write the document: {}", e))?;
        zip.write_all(content.as_bytes())
            .map_err(|e| format!("Couldn't write the document: {}", e))?;
    }
    zip.finish()
        .map(Cursor::into_inner)
        .map_err(|e| format!("Couldn't write the document: {}", e))
}

fn parse_blocks(markdown: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut paragraph: Vec<String> = Vec::new();
    let mut table: Vec<Vec<String>> = Vec::new();
    let mut code: Option<Vec<String>> = None;

    fn flush(paragraph: &mut Vec<String>, table: &mut Vec<Vec<String>>, blocks: &mut Vec<Block>) {
        if !paragraph.is_empty() {
            blocks.push(Block::Paragraph(paragraph.join(" ")));
            paragraph.clear();
        }
        if !table.is_empty() {
            blocks.push(Block::Table(std::mem::take(table)));
        }
    }

    for raw in markdown.lines() {
        let line = raw.trim_end();
        let trimmed = line.trim_start();

        if let Some(lines) = code.as_mut() {
            if trimmed.starts_with("```") {
                blocks.push(Block::Code(lines.join("\n")));
                code = None;
            } else {
                lines.push(line.to_string());
            }
            continue;
        }
        if trimmed.starts_with("```") {
            flush(&mut paragraph, &mut table, &mut blocks);
            code = Some(Vec::new());
            continue;
        }
        if trimmed.is_empty() {
            flush(&mut paragraph, &mut table, &mut blocks);
            continue;
        }
        if trimmed.starts_with('|') {
            if !paragraph.is_empty() {
                flush(&mut paragraph, &mut table, &mut blocks);
            }
            let cells = table_cells(trimmed);
            let is_separator = cells
                .iter()
                .all(|c| !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':' | ' ')));
            if !is_separator {
                table.push(cells);
            }
            continue;
        }
        if !table.is_empty() {
            flush(&mut paragraph, &mut table, &mut blocks);
        }
        if let Some(heading) = heading(trimmed) {
            flush(&mut paragraph, &mut table, &mut blocks);
            blocks.push(heading);
            continue;
        }
        if is_rule(trimmed) {
            flush(&mut paragraph, &mut table, &mut blocks);
            blocks.push(Block::Rule);
            continue;
        }
        if let Some(item) = list_item(line) {
            flush(&mut paragraph, &mut table, &mut blocks);
            blocks.push(item);
            continue;
        }
        if let Some(quote) = trimmed.strip_prefix('>') {
            flush(&mut paragraph, &mut table, &mut blocks);
            blocks.push(Block::Quote(quote.trim().to_string()));
            continue;
        }
        // Two trailing spaces or a backslash end a line inside a paragraph.
        let hard_break = raw.ends_with("  ") || line.ends_with('\\');
        paragraph.push(line.trim_end_matches('\\').trim().to_string());
        if hard_break {
            flush(&mut paragraph, &mut table, &mut blocks);
        }
    }
    if let Some(lines) = code {
        blocks.push(Block::Code(lines.join("\n")));
    }
    flush(&mut paragraph, &mut table, &mut blocks);
    blocks
}

fn heading(line: &str) -> Option<Block> {
    let level = line.chars().take_while(|&c| c == '#').count();
    if (1..=6).contains(&level) && line[level..].starts_with(' ') {
        let mut text = line[level..].trim();
        // A closing run of # counts only after a space: "Sync on C#" keeps its #.
        let without_closing = text.trim_end_matches('#');
        if without_closing.is_empty() || without_closing.ends_with(' ') {
            text = without_closing.trim_end();
        }
        Some(Block::Heading(level.min(3) as u8, text.to_string()))
    } else {
        None
    }
}

fn is_rule(line: &str) -> bool {
    let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
    compact.len() >= 3
        && ["-", "*", "_"]
            .iter()
            .any(|m| compact.chars().all(|c| c.to_string() == *m))
}

fn list_item(line: &str) -> Option<Block> {
    let indent = line.len() - line.trim_start().len();
    let level = (indent / 2).min(3) as u8;
    let rest = line.trim_start();
    for bullet in ["- ", "* ", "+ "] {
        if let Some(text) = rest.strip_prefix(bullet) {
            let text = text
                .strip_prefix("[ ] ")
                .map(|t| format!("☐ {}", t))
                .or_else(|| text.strip_prefix("[x] ").map(|t| format!("☑ {}", t)))
                .unwrap_or_else(|| text.to_string());
            return Some(Block::ListItem {
                level,
                marker: "•".to_string(),
                text,
            });
        }
    }
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() && digits.len() <= 4 {
        let after = &rest[digits.len()..];
        if let Some(text) = after
            .strip_prefix(". ")
            .or_else(|| after.strip_prefix(") "))
        {
            return Some(Block::ListItem {
                level,
                marker: format!("{}.", digits),
                text: text.to_string(),
            });
        }
    }
    None
}

fn table_cells(line: &str) -> Vec<String> {
    let inner = line.trim().trim_start_matches('|');
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => cell.push(chars.next().unwrap()),
            '|' => cells.push(std::mem::take(&mut cell).trim().to_string()),
            _ => cell.push(c),
        }
    }
    cells.push(cell.trim().to_string());
    cells
}

/// Splits Markdown inline text into runs: **bold**, *italic*, `code`, and
/// [links](url) shown as their text. HTML line breaks become spaces.
fn inline_runs(text: &str) -> Vec<Run> {
    let text = text
        .replace("<br>", " ")
        .replace("<br/>", " ")
        .replace("<br />", " ");
    let chars: Vec<char> = text.chars().collect();
    let mut runs = Vec::new();
    let mut current = String::new();
    let (mut bold, mut italic) = (false, false);
    let mut i = 0;

    let push = |runs: &mut Vec<Run>, current: &mut String, bold, italic, code| {
        if !current.is_empty() {
            runs.push(Run {
                text: std::mem::take(current),
                bold,
                italic,
                code,
            });
        }
    };

    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c == '\\' && next.is_some_and(|n| "\\`*_[]()#|<>-".contains(n)) {
            current.push(next.unwrap());
            i += 2;
        } else if (c == '*' || c == '_') && next == Some(c) {
            push(&mut runs, &mut current, bold, italic, false);
            bold = !bold;
            i += 2;
        } else if c == '*' && (italic || next.is_some_and(|n| !n.is_whitespace())) {
            push(&mut runs, &mut current, bold, italic, false);
            italic = !italic;
            i += 1;
        } else if c == '`' {
            if let Some(end) = chars[i + 1..].iter().position(|&x| x == '`') {
                push(&mut runs, &mut current, bold, italic, false);
                let code: String = chars[i + 1..i + 1 + end].iter().collect();
                runs.push(Run {
                    text: code,
                    bold,
                    italic,
                    code: true,
                });
                i += end + 2;
            } else {
                current.push(c);
                i += 1;
            }
        } else if c == '[' {
            let close = chars[i + 1..].iter().position(|&x| x == ']');
            match close {
                Some(end) if chars.get(i + end + 2) == Some(&'(') => {
                    let after = i + end + 3;
                    if let Some(paren) = chars[after..].iter().position(|&x| x == ')') {
                        current.extend(&chars[i + 1..i + 1 + end]);
                        i = after + paren + 1;
                    } else {
                        current.push(c);
                        i += 1;
                    }
                }
                _ => {
                    current.push(c);
                    i += 1;
                }
            }
        } else {
            current.push(c);
            i += 1;
        }
    }
    push(&mut runs, &mut current, bold, italic, false);
    runs
}

fn runs_xml(text: &str, force_bold: bool) -> String {
    inline_runs(text)
        .into_iter()
        .map(|run| {
            // Word expects rStyle first, then b, then i.
            let mut props = String::new();
            if run.code {
                props.push_str(r#"<w:rStyle w:val="CodeChar"/>"#);
            }
            if run.bold || force_bold {
                props.push_str("<w:b/>");
            }
            if run.italic {
                props.push_str("<w:i/>");
            }
            let props = if props.is_empty() {
                String::new()
            } else {
                format!("<w:rPr>{}</w:rPr>", props)
            };
            format!(
                r#"<w:r>{}<w:t xml:space="preserve">{}</w:t></w:r>"#,
                props,
                escape(&run.text)
            )
        })
        .collect()
}

fn paragraph_xml(style: Option<&str>, extra_props: &str, runs: &str) -> String {
    let style = style
        .map(|s| format!(r#"<w:pStyle w:val="{}"/>"#, s))
        .unwrap_or_default();
    format!("<w:p><w:pPr>{}{}</w:pPr>{}</w:p>", style, extra_props, runs)
}

fn block_xml(block: &Block) -> String {
    match block {
        Block::Heading(level, text) => paragraph_xml(
            Some(&format!("Heading{}", level)),
            "",
            &runs_xml(text, false),
        ),
        Block::Paragraph(text) => paragraph_xml(None, "", &runs_xml(text, false)),
        Block::Quote(text) => paragraph_xml(Some("Quote"), "", &runs_xml(text, false)),
        Block::ListItem {
            level,
            marker,
            text,
        } => {
            let left = 360 * (*level as u32 + 1);
            let props = format!(r#"<w:ind w:left="{}" w:hanging="360"/>"#, left);
            let marker = format!(
                r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r><w:r><w:tab/></w:r>"#,
                escape(marker)
            );
            paragraph_xml(
                Some("ListParagraph"),
                &props,
                &(marker + &runs_xml(text, false)),
            )
        }
        Block::Code(text) => text
            .split('\n')
            .map(|line| {
                let run = format!(
                    r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
                    escape(line)
                );
                paragraph_xml(Some("Code"), "", &run)
            })
            .collect(),
        Block::Rule => paragraph_xml(
            None,
            r#"<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="BFBFBF"/></w:pBdr>"#,
            "",
        ),
        Block::Table(rows) => table_xml(rows),
    }
}

fn table_xml(rows: &[Vec<String>]) -> String {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
    let width = 9026 / columns;
    let grid: String = (0..columns)
        .map(|_| format!(r#"<w:gridCol w:w="{}"/>"#, width))
        .collect();
    let body: String = rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            let cells: String = (0..columns)
                .map(|c| {
                    let text = row.get(c).map(String::as_str).unwrap_or("");
                    format!(
                        r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/></w:tcPr>{}</w:tc>"#,
                        width,
                        paragraph_xml(
                            None,
                            r#"<w:spacing w:after="0"/>"#,
                            &runs_xml(text, index == 0)
                        )
                    )
                })
                .collect();
            let header = if index == 0 {
                "<w:trPr><w:tblHeader/></w:trPr>"
            } else {
                ""
            };
            format!("<w:tr>{}{}</w:tr>", header, cells)
        })
        .collect();
    // An empty paragraph after the table keeps two tables in a row apart.
    format!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>{}</w:tblGrid>{}</w:tbl><w:p/>"#,
        grid, body
    )
}

/// Escapes text for XML and drops characters XML can't hold.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => out.push(c),
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>"#;

const DOCUMENT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr><w:rPr><w:i/><w:color w:val="595959"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Consolas"/><w:sz w:val="18"/></w:rPr></w:style><w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Consolas"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="table" w:styleId="Table"><w:name w:val="Table"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/></w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>"#;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn document_xml(docx: &[u8]) -> String {
        let mut archive = zip::ZipArchive::new(Cursor::new(docx)).unwrap();
        let mut xml = String::new();
        archive
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        xml
    }

    #[test]
    fn reads_the_markdown_that_summaries_use() {
        let blocks = parse_blocks(
            "# Weekly sync\n\nFirst line\nsame paragraph\n\n## Decisions\n- Ship it\n  - Nested\n1. One\n\n| Owner | Task |\n| --- | --- |\n| Ana | Draft \\| plan |\n\n---\n> quoted\n```\nlet x = 1;\n```",
        );
        assert_eq!(
            blocks,
            vec![
                Block::Heading(1, "Weekly sync".into()),
                Block::Paragraph("First line same paragraph".into()),
                Block::Heading(2, "Decisions".into()),
                Block::ListItem {
                    level: 0,
                    marker: "•".into(),
                    text: "Ship it".into()
                },
                Block::ListItem {
                    level: 1,
                    marker: "•".into(),
                    text: "Nested".into()
                },
                Block::ListItem {
                    level: 0,
                    marker: "1.".into(),
                    text: "One".into()
                },
                Block::Table(vec![
                    vec!["Owner".into(), "Task".into()],
                    vec!["Ana".into(), "Draft | plan".into()],
                ]),
                Block::Rule,
                Block::Quote("quoted".into()),
                Block::Code("let x = 1;".into()),
            ]
        );
    }

    #[test]
    fn two_trailing_spaces_end_a_paragraph() {
        let blocks = parse_blocks("[00:01] Hello  \n[00:05] Next  ");
        assert_eq!(
            blocks,
            vec![
                Block::Paragraph("[00:01] Hello".into()),
                Block::Paragraph("[00:05] Next".into()),
            ]
        );
    }

    #[test]
    fn inline_markup_becomes_runs() {
        let runs = inline_runs("Plain **bold** and *it* with `code` and [a link](https://x.y)");
        let summary: Vec<(String, bool, bool, bool)> = runs
            .into_iter()
            .map(|r| (r.text, r.bold, r.italic, r.code))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("Plain ".into(), false, false, false),
                ("bold".into(), true, false, false),
                (" and ".into(), false, false, false),
                ("it".into(), false, true, false),
                (" with ".into(), false, false, false),
                ("code".into(), false, false, true),
                (" and a link".into(), false, false, false),
            ]
        );
        // Escaped characters are text.
        assert_eq!(inline_runs(r"a \<b\> \*c\* \[d\]")[0].text, "a <b> *c* [d]");
        // A lone asterisk followed by a space is just text.
        assert_eq!(inline_runs("2 * 3")[0].text, "2 * 3");
    }

    #[test]
    fn writes_a_word_package_with_escaped_text() {
        let docx = markdown_to_docx(
            "# A & B <C>\n\nNon-Latin: 会议 记录, ümlaut\u{0007}",
            "A & B",
        )
        .unwrap();
        let mut archive = zip::ZipArchive::new(Cursor::new(&docx)).unwrap();
        for name in [
            "[Content_Types].xml",
            "_rels/.rels",
            "docProps/core.xml",
            "word/_rels/document.xml.rels",
            "word/styles.xml",
            "word/document.xml",
        ] {
            assert!(archive.by_name(name).is_ok(), "missing {}", name);
        }
        let xml = document_xml(&docx);
        assert!(xml.contains("A &amp; B &lt;C&gt;"));
        assert!(xml.contains("会议 记录, ümlaut"));
        assert!(!xml.contains('\u{0007}'));
        assert!(xml.contains(r#"<w:pStyle w:val="Heading1"/>"#));
    }

    #[test]
    fn headings_keep_a_hash_that_is_part_of_the_text() {
        assert_eq!(
            parse_blocks("# Sync on C#"),
            vec![Block::Heading(1, "Sync on C#".into())]
        );
        assert_eq!(
            parse_blocks("## Notes ##"),
            vec![Block::Heading(2, "Notes".into())]
        );
    }

    #[test]
    fn code_style_comes_before_bold_and_italic() {
        let xml = runs_xml("`API`", true);
        assert!(xml.contains(r#"<w:rPr><w:rStyle w:val="CodeChar"/><w:b/></w:rPr>"#));
    }
}
