use crate::markdown::RunKind;
use crate::metrics::{baseline_from_top, measure_mono};
use ratex_parser::parse_node::{Mode, ParseNode};
use serde::{Deserialize, Serialize};

/// Single positioned text run inside a laid-out math expression.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MathRun {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub font_size: f64,
    pub text: String,
    pub italic: bool,
    pub is_mono: bool,
}

/// Horizontal or radical bar inside a laid-out math expression (`\frac` bar, `\sqrt` overbar).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MathRule {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub thickness: f64,
}

/// Single positioned `KaTeX` glyph inside a laid-out math expression (`RaTeX`).
#[derive(Debug, Clone, PartialEq)]
pub struct MathGlyphItem {
    /// X position relative to the `MathLayout` top-left (px).
    pub x: f64,
    /// Baseline Y position relative to the `MathLayout` top-left (px, y-down).
    pub y: f64,
    pub font_size: f32,
    /// `KaTeX` font identifier (e.g. `"Main-Regular"`, `"Math-Italic"`), or empty if fallback.
    pub font_name: String,
    /// Original Unicode scalar from `DisplayItem::GlyphPath::char_code`.
    pub char_code: u32,
    /// Mapped `.ttf` cmap char via `ratex_font::katex_ttf_glyph_char`.
    pub mapped_char: char,
    /// Explicit sRGB RGBA color if non-default (`Some`), or `None` to inherit theme foreground.
    pub color_rgba: Option<[f32; 4]>,
}

/// Filled SVG-style `RaTeX` path command contour (delimiters, radical surds, arrows).
#[derive(Debug, Clone, PartialEq)]
pub struct MathPathItem {
    /// Origin X relative to the `MathLayout` top-left (px).
    pub x: f64,
    /// Origin Y relative to the `MathLayout` top-left (px, y-down).
    pub y: f64,
    /// Em-to-px scale factor (`em_px`).
    pub scale_px: f32,
    /// Deterministic 64-bit hash of `commands` for `SlugGlyphCache`.
    pub path_hash: u64,
    pub commands: Vec<ratex_types::path_command::PathCommand>,
    pub color_rgba: Option<[f32; 4]>,
}

/// Solid rectangle inside a laid-out math expression (`\colorbox`, array rules, colored bars).
#[derive(Debug, Clone, PartialEq)]
pub struct MathRectItem {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color_rgba: Option<[f32; 4]>,
}

/// Flattened stroke segment from an open `RaTeX` path (`fill: false`, e.g. `\oiint`, `\angl`, `\cancel`).
#[derive(Debug, Clone, PartialEq)]
pub struct MathStrokeSegment {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub stroke_width: f32,
    pub color_rgba: Option<[f32; 4]>,
}

/// Output of laying out one math expression (or monospace fallback pill if malformed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MathLayout {
    pub width: f64,
    pub height: f64,
    pub baseline: f64,
    pub runs: Vec<MathRun>,
    pub rules: Vec<MathRule>,
    pub spoken_label: String,
    pub math_ml: String,
    pub is_fallback: bool,
    #[serde(skip, default)]
    pub glyphs: Vec<MathGlyphItem>,
    #[serde(skip, default)]
    pub paths: Vec<MathPathItem>,
    #[serde(skip, default)]
    pub rects: Vec<MathRectItem>,
    #[serde(skip, default)]
    pub strokes: Vec<MathStrokeSegment>,
}

/// Pluggable math layouter trait (implemented by [`crate::RatexMathLayouter`]).
pub trait MathLayouter {
    fn layout_math(&self, latex: &str, display_mode: bool) -> MathLayout;

    fn layout_math_sized(
        &self,
        latex: &str,
        display_mode: bool,
        _body_font_size: f64,
    ) -> MathLayout {
        self.layout_math(latex, display_mode)
    }
}

pub(crate) fn fallback_layout(raw: &str, font_size: f64) -> MathLayout {
    let mono_size = font_size * 0.88;
    let text_w = measure_mono(raw, mono_size);
    let width = (text_w + 12.0).max(28.0);
    let base = baseline_from_top(RunKind::MathFallback, mono_size);
    let pad_y = 2.0;
    let height = mono_size + pad_y * 2.0 + font_size * 0.25;
    let baseline = pad_y + base;
    MathLayout {
        width,
        height,
        baseline,
        runs: vec![MathRun {
            x: 6.0,
            y: pad_y,
            width: text_w,
            height: mono_size,
            font_size: mono_size,
            text: raw.to_owned(),
            italic: false,
            is_mono: true,
        }],
        rules: Vec::new(),
        spoken_label: raw.to_owned(),
        math_ml: format!("<math><mtext>{}</mtext></math>", escape_xml(raw)),
        is_fallback: true,
        glyphs: Vec::new(),
        paths: Vec::new(),
        rects: Vec::new(),
        strokes: Vec::new(),
    }
}

/// Derive accessible spoken math prose and `MathML` directly from `ratex_parser`'s AST.
pub(crate) fn spoken_and_mathml_from_ast(
    nodes: &[ParseNode],
    display_mode: bool,
) -> (String, String) {
    let spoken = speak_seq(nodes);
    let math_ml = format!(
        "<math display=\"{}\">{}</math>",
        if display_mode { "block" } else { "inline" },
        mathml_seq(nodes)
    );
    (spoken, math_ml)
}

fn speak_seq(nodes: &[ParseNode]) -> String {
    nodes
        .iter()
        .map(speak_node)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn speak_node(node: &ParseNode) -> String {
    match node {
        ParseNode::MathOrd { text, .. }
        | ParseNode::TextOrd { text, .. }
        | ParseNode::Atom { text, .. }
        | ParseNode::OpToken { text, .. } => speak_token(text).to_owned(),
        ParseNode::OrdGroup { body, .. }
        | ParseNode::Color { body, .. }
        | ParseNode::Styling { body, .. }
        | ParseNode::Sizing { body, .. }
        | ParseNode::MClass { body, .. }
        | ParseNode::OperatorName { body, .. }
        | ParseNode::HBox { body, .. }
        | ParseNode::Pmb { body, .. }
        | ParseNode::Html { body, .. }
        | ParseNode::LeftRight { body, .. } => speak_seq(body),
        ParseNode::Text { body, .. } => body.iter().map(speak_text_atom).collect(),
        ParseNode::Font { body, .. }
        | ParseNode::Overline { body, .. }
        | ParseNode::Underline { body, .. }
        | ParseNode::Smash { body, .. }
        | ParseNode::Enclose { body, .. }
        | ParseNode::Lap { body, .. }
        | ParseNode::RaiseBox { body, .. }
        | ParseNode::VCenter { body, .. } => speak_node(body),
        ParseNode::Accent { base, .. }
        | ParseNode::AccentUnder { base, .. }
        | ParseNode::HorizBrace { base, .. } => speak_node(base),
        ParseNode::GenFrac { numer, denom, .. } => {
            format!("fraction {} over {}", speak_node(numer), speak_node(denom))
        }
        ParseNode::Sqrt { body, .. } => format!("square root of {}", speak_node(body)),
        ParseNode::SupSub { base, sup, sub, .. } => {
            speak_script(base.as_deref(), sup.as_deref(), sub.as_deref())
        }
        ParseNode::Op { name, body, .. } => {
            if let Some(nodes) = body {
                speak_seq(nodes)
            } else {
                name.as_deref()
                    .map_or_else(String::new, |n| speak_token(n).to_owned())
            }
        }
        ParseNode::Array { body, .. } => body
            .iter()
            .map(|row| speak_seq(row))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("; "),
        ParseNode::Verb { body, .. } | ParseNode::Raw { string: body, .. } => body.clone(),
        _ => String::new(),
    }
}

fn speak_text_atom(node: &ParseNode) -> String {
    match node {
        ParseNode::TextOrd { text, .. }
        | ParseNode::MathOrd { text, .. }
        | ParseNode::Atom { text, .. }
        | ParseNode::SpacingNode { text, .. } => text.clone(),
        other => speak_node(other),
    }
}

fn speak_script(
    base: Option<&ParseNode>,
    upper: Option<&ParseNode>,
    lower: Option<&ParseNode>,
) -> String {
    let mut out = base.map_or_else(String::new, speak_node);
    if let Some(s) = lower {
        let spoken = speak_node(s);
        if !spoken.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str("sub ");
            out.push_str(&spoken);
        }
    }
    if let Some(s) = upper {
        let spoken = speak_node(s);
        if !spoken.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            if spoken == "2" {
                out.push_str("squared");
            } else if spoken == "3" {
                out.push_str("cubed");
            } else {
                out.push_str("to the power of ");
                out.push_str(&spoken);
            }
        }
    }
    out
}

fn speak_token(tok: &str) -> &str {
    let clean = tok.strip_prefix('\\').unwrap_or(tok);
    match clean {
        "+" => "plus",
        "−" | "-" => "minus",
        "=" => "equals",
        "×" | "⋅" | "times" | "cdot" => "times",
        "÷" | "div" => "divided by",
        "±" | "pm" => "plus or minus",
        "≤" | "le" | "leq" => "less than or equal to",
        "≥" | "ge" | "geq" => "greater than or equal to",
        "≠" | "ne" | "neq" => "not equal to",
        "≈" | "approx" => "approximately equals",
        "→" | "to" | "rightarrow" => "to",
        "∞" | "infty" => "infinity",
        "∑" | "sum" => "sum",
        "∫" | "int" => "integral",
        other => other,
    }
}

fn mathml_seq(nodes: &[ParseNode]) -> String {
    nodes.iter().map(mathml_node).collect()
}

fn mathml_node(node: &ParseNode) -> String {
    match node {
        ParseNode::MathOrd { text, .. } => format!("<mi>{}</mi>", escape_xml(clean_cmd(text))),
        ParseNode::TextOrd { text, mode, .. } => {
            if *mode == Mode::Text {
                format!("<mtext>{}</mtext>", escape_xml(text))
            } else if text.chars().all(|c| c.is_ascii_digit() || c == '.') {
                format!("<mn>{}</mn>", escape_xml(text))
            } else {
                format!("<mi>{}</mi>", escape_xml(clean_cmd(text)))
            }
        }
        ParseNode::Atom { text, .. } | ParseNode::OpToken { text, .. } => {
            format!("<mo>{}</mo>", escape_xml(clean_cmd(text)))
        }
        ParseNode::SpacingNode { .. } | ParseNode::Kern { .. } => {
            "<mspace width=\"0.3em\"/>".to_owned()
        }
        ParseNode::OrdGroup { body, .. } => format!("<mrow>{}</mrow>", mathml_seq(body)),
        ParseNode::Color { body, .. }
        | ParseNode::Styling { body, .. }
        | ParseNode::Sizing { body, .. }
        | ParseNode::MClass { body, .. }
        | ParseNode::OperatorName { body, .. }
        | ParseNode::HBox { body, .. }
        | ParseNode::Pmb { body, .. }
        | ParseNode::Html { body, .. } => mathml_seq(body),
        ParseNode::Text { body, .. } => {
            let raw: String = body.iter().map(speak_text_atom).collect();
            format!("<mtext>{}</mtext>", escape_xml(&raw))
        }
        ParseNode::LeftRight {
            body, left, right, ..
        } => mathml_leftright(body, left, right),
        ParseNode::Font { body, .. }
        | ParseNode::Overline { body, .. }
        | ParseNode::Underline { body, .. }
        | ParseNode::Smash { body, .. }
        | ParseNode::Enclose { body, .. }
        | ParseNode::Lap { body, .. }
        | ParseNode::RaiseBox { body, .. }
        | ParseNode::VCenter { body, .. } => mathml_node(body),
        ParseNode::Accent { base, .. }
        | ParseNode::AccentUnder { base, .. }
        | ParseNode::HorizBrace { base, .. } => mathml_node(base),
        ParseNode::GenFrac { numer, denom, .. } => format!(
            "<mfrac>{}{}</mfrac>",
            mathml_node(numer),
            mathml_node(denom)
        ),
        ParseNode::Sqrt { body, index, .. } => match index {
            Some(idx) => format!("<mroot>{}{}</mroot>", mathml_node(body), mathml_node(idx)),
            None => format!("<msqrt>{}</msqrt>", mathml_node(body)),
        },
        ParseNode::SupSub { base, sup, sub, .. } => {
            mathml_supsub(base.as_deref(), sup.as_deref(), sub.as_deref())
        }
        ParseNode::Op { name, body, .. } => match body {
            Some(nodes) => format!("<mo>{}</mo>", mathml_seq(nodes)),
            None => format!(
                "<mo>{}</mo>",
                escape_xml(name.as_deref().map_or("", clean_cmd))
            ),
        },
        ParseNode::Array { body, .. } => mathml_array(body),
        ParseNode::Verb { body, .. } | ParseNode::Raw { string: body, .. } => {
            format!("<mtext>{}</mtext>", escape_xml(body))
        }
        _ => String::new(),
    }
}

fn mathml_leftright(body: &[ParseNode], left: &str, right: &str) -> String {
    let mut out = String::from("<mrow>");
    if left != "." {
        out.push_str("<mo>");
        out.push_str(&escape_xml(clean_cmd(left)));
        out.push_str("</mo>");
    }
    out.push_str(&mathml_seq(body));
    if right != "." {
        out.push_str("<mo>");
        out.push_str(&escape_xml(clean_cmd(right)));
        out.push_str("</mo>");
    }
    out.push_str("</mrow>");
    out
}

fn mathml_supsub(
    base: Option<&ParseNode>,
    upper: Option<&ParseNode>,
    lower: Option<&ParseNode>,
) -> String {
    let b = base.map_or_else(|| "<mrow/>".to_owned(), mathml_node);
    match (lower, upper) {
        (Some(sb), Some(sp)) => format!(
            "<msubsup>{b}{}{}</msubsup>",
            mathml_node(sb),
            mathml_node(sp)
        ),
        (None, Some(sp)) => format!("<msup>{b}{}</msup>", mathml_node(sp)),
        (Some(sb), None) => format!("<msub>{b}{}</msub>", mathml_node(sb)),
        (None, None) => b,
    }
}

fn mathml_array(body: &[Vec<ParseNode>]) -> String {
    let mut out = String::from("<mtable>");
    for row in body {
        out.push_str("<mtr>");
        for cell in row {
            out.push_str("<mtd>");
            out.push_str(&mathml_node(cell));
            out.push_str("</mtd>");
        }
        out.push_str("</mtr>");
    }
    out.push_str("</mtable>");
    out
}

fn clean_cmd(tok: &str) -> &str {
    tok.strip_prefix('\\').unwrap_or(tok)
}

fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
