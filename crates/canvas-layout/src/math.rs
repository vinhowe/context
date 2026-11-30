use crate::markdown::RunKind;
use crate::metrics::{baseline_from_top, math_italic_correction, measure_text};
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

/// Pluggable math layouter trait (`BuiltInMathLayouter` / `RatexMathLayouter`).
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

/// Pure-Rust, panic-free, deterministic LaTeX AST layouter producing positioned boxes,
/// fraction/radical bars, spoken math strings, and `MathML`.
#[derive(Debug, Default, Clone, Copy)]
pub struct BuiltInMathLayouter;

impl MathLayouter for BuiltInMathLayouter {
    fn layout_math(&self, latex: &str, display_mode: bool) -> MathLayout {
        let trimmed = latex.trim();
        let base_size = if display_mode { 18.0 } else { 14.5 };
        if trimmed.is_empty() {
            return fallback_layout(latex, base_size);
        }
        let Ok(nodes) = parse_latex(trimmed) else {
            return fallback_layout(trimmed, base_size);
        };
        if nodes.is_empty() {
            return fallback_layout(trimmed, base_size);
        }
        let boxed = layout_seq(&nodes, base_size);
        let spoken = speak_seq(&nodes);
        let math_ml = format!(
            "<math display=\"{}\">{}</math>",
            if display_mode { "block" } else { "inline" },
            mathml_seq(&nodes)
        );
        MathLayout {
            width: boxed.width,
            height: boxed.height,
            baseline: boxed.baseline,
            runs: boxed.runs,
            rules: boxed.rules,
            spoken_label: spoken,
            math_ml,
            is_fallback: false,
            glyphs: Vec::new(),
            paths: Vec::new(),
            rects: Vec::new(),
            strokes: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MatrixDelim {
    None,
    Paren,
    Bracket,
    Bar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnvKind {
    Aligned,
    Gathered,
    Cases,
    Matrix(MatrixDelim),
}

type MathRow = Vec<Vec<MathNode>>;

#[derive(Debug, Clone)]
enum MathNode {
    Ident(String),
    Number(String),
    Op(String),
    TextRun(String),
    Space(f64),
    Group(Vec<Self>),
    Frac {
        num: Box<Self>,
        den: Box<Self>,
    },
    Sqrt(Box<Self>),
    Script {
        base: Box<Self>,
        sup: Option<Box<Self>>,
        sub: Option<Box<Self>>,
    },
    Env {
        kind: EnvKind,
        rows: Vec<MathRow>,
    },
}

struct BoxLayout {
    width: f64,
    height: f64,
    baseline: f64,
    runs: Vec<MathRun>,
    rules: Vec<MathRule>,
}

impl BoxLayout {
    fn shift(&mut self, dx: f64, dy: f64) {
        for run in &mut self.runs {
            run.x += dx;
            run.y += dy;
        }
        for rule in &mut self.rules {
            rule.x += dx;
            rule.y += dy;
        }
    }
}

pub(crate) fn fallback_layout(raw: &str, font_size: f64) -> MathLayout {
    let mono_size = font_size * 0.88;
    let text_w = measure_text(raw, RunKind::MathFallback, mono_size, false, false);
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

#[derive(Debug, Clone, PartialEq, Eq)]
enum Tok {
    LBrace,
    RBrace,
    Caret,
    Underscore,
    Amp,
    RowBreak,
    Cmd(String),
    UprightText(String),
    Text(String),
}

fn tokenize(input: &str) -> Result<Vec<Tok>, ()> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0_usize;
    while let Some(&ch) = chars.get(i) {
        match ch {
            ' ' | '\t' | '\n' | '\r' => i += 1,
            '{' => {
                out.push(Tok::LBrace);
                i += 1;
            }
            '}' => {
                out.push(Tok::RBrace);
                i += 1;
            }
            '^' => {
                out.push(Tok::Caret);
                i += 1;
            }
            '_' => {
                out.push(Tok::Underscore);
                i += 1;
            }
            '&' => {
                out.push(Tok::Amp);
                i += 1;
            }
            '\\' => tokenize_backslash(&chars, &mut i, &mut out)?,
            c if c.is_ascii_digit() || c == '.' => {
                let mut num = String::new();
                while let Some(&d) = chars.get(i) {
                    if d.is_ascii_digit() || d == '.' {
                        num.push(d);
                        i += 1;
                    } else {
                        break;
                    }
                }
                out.push(Tok::Text(num));
            }
            other => {
                out.push(Tok::Text(other.to_string()));
                i += 1;
            }
        }
    }
    Ok(out)
}

fn tokenize_backslash(chars: &[char], i: &mut usize, out: &mut Vec<Tok>) -> Result<(), ()> {
    *i += 1;
    let mut cmd = String::new();
    while let Some(&c) = chars.get(*i) {
        if c.is_ascii_alphabetic() {
            cmd.push(c);
            *i += 1;
        } else {
            break;
        }
    }
    if cmd.is_empty() {
        let Some(&escaped) = chars.get(*i) else {
            return Err(());
        };
        *i += 1;
        if escaped == '\\' {
            skip_optional_bracket_arg(chars, i);
            out.push(Tok::RowBreak);
        } else if matches!(escaped, ',' | ';' | ':' | '!' | ' ') {
            out.push(Tok::Cmd(escaped.to_string()));
        } else {
            out.push(Tok::Text(escaped.to_string()));
        }
        return Ok(());
    }
    if matches!(cmd.as_str(), "text" | "mathrm")
        && let Some(raw) = read_braced_raw(chars, i)
    {
        out.push(Tok::UprightText(raw));
        return Ok(());
    }
    out.push(Tok::Cmd(cmd));
    Ok(())
}

fn skip_optional_bracket_arg(chars: &[char], i: &mut usize) {
    let mut probe = *i;
    while matches!(chars.get(probe), Some(' ' | '\t')) {
        probe += 1;
    }
    if chars.get(probe) != Some(&'[') {
        return;
    }
    probe += 1;
    while let Some(&c) = chars.get(probe) {
        probe += 1;
        if c == ']' {
            *i = probe;
            return;
        }
    }
}

fn read_braced_raw(chars: &[char], i: &mut usize) -> Option<String> {
    let mut probe = *i;
    while matches!(chars.get(probe), Some(' ' | '\t')) {
        probe += 1;
    }
    if chars.get(probe) != Some(&'{') {
        return None;
    }
    probe += 1;
    let mut depth = 1_usize;
    let mut out = String::new();
    while let Some(&c) = chars.get(probe) {
        probe += 1;
        match c {
            '{' => {
                depth += 1;
                out.push(c);
            }
            '}' => {
                depth -= 1;
                if depth == 0 {
                    *i = probe;
                    return Some(out);
                }
                out.push(c);
            }
            other => out.push(other),
        }
    }
    None
}

fn parse_latex(input: &str) -> Result<Vec<MathNode>, ()> {
    let tokens = tokenize(input)?;
    let mut pos = 0_usize;
    let (rows, had_amp) = parse_rows(&tokens, &mut pos, None)?;
    if pos != tokens.len() {
        return Err(());
    }
    if rows.len() == 1
        && let Some(first_row) = rows.first()
        && first_row.len() == 1
        && !had_amp
    {
        return Ok(first_row.first().cloned().unwrap_or_default());
    }
    let kind = if had_amp {
        EnvKind::Aligned
    } else {
        EnvKind::Gathered
    };
    Ok(vec![MathNode::Env { kind, rows }])
}

fn parse_rows(
    tokens: &[Tok],
    pos: &mut usize,
    end_env: Option<&str>,
) -> Result<(Vec<MathRow>, bool), ()> {
    let mut rows: Vec<MathRow> = Vec::new();
    let mut row: MathRow = Vec::new();
    let mut had_amp = false;

    loop {
        let cell = parse_sequence(tokens, pos, false, true)?;
        row.push(cell);
        match tokens.get(*pos) {
            Some(Tok::Amp) => {
                had_amp = true;
                *pos += 1;
            }
            Some(Tok::RowBreak) => {
                *pos += 1;
                rows.push(row);
                row = Vec::new();
            }
            Some(Tok::Cmd(cmd)) if cmd == "end" && end_env.is_some() => {
                *pos += 1;
                let closed = parse_env_name(tokens, pos)?;
                if Some(closed.as_str()) != end_env {
                    return Err(());
                }
                if !is_empty_trailing_row(&row, !rows.is_empty()) {
                    rows.push(row);
                }
                return Ok((rows, had_amp));
            }
            None if end_env.is_none() => {
                if !is_empty_trailing_row(&row, !rows.is_empty()) {
                    rows.push(row);
                }
                return Ok((rows, had_amp));
            }
            _ => return Err(()),
        }
    }
}

fn is_empty_trailing_row(row: &[Vec<MathNode>], has_prior_rows: bool) -> bool {
    has_prior_rows && row.len() == 1 && row.first().is_some_and(Vec::is_empty)
}

fn parse_sequence(
    tokens: &[Tok],
    pos: &mut usize,
    stop_rbrace: bool,
    stop_row_delim: bool,
) -> Result<Vec<MathNode>, ()> {
    let mut nodes = Vec::new();
    while let Some(tok) = tokens.get(*pos) {
        if stop_rbrace && *tok == Tok::RBrace {
            *pos += 1;
            return Ok(nodes);
        }
        if stop_row_delim
            && (matches!(tok, Tok::Amp | Tok::RowBreak) || matches!(tok, Tok::Cmd(c) if c == "end"))
        {
            return Ok(nodes);
        }
        if *tok == Tok::RBrace {
            return Err(());
        }
        let mut base = parse_atom(tokens, pos)?;
        let mut upper: Option<Box<MathNode>> = None;
        let mut lower: Option<Box<MathNode>> = None;
        while let Some(next) = tokens.get(*pos) {
            match next {
                Tok::Caret => {
                    *pos += 1;
                    upper = Some(Box::new(parse_atom(tokens, pos)?));
                }
                Tok::Underscore => {
                    *pos += 1;
                    lower = Some(Box::new(parse_atom(tokens, pos)?));
                }
                _ => break,
            }
        }
        if upper.is_some() || lower.is_some() {
            base = MathNode::Script {
                base: Box::new(base),
                sup: upper,
                sub: lower,
            };
        }
        nodes.push(base);
    }
    if stop_rbrace {
        return Err(());
    }
    Ok(nodes)
}

fn parse_atom(tokens: &[Tok], pos: &mut usize) -> Result<MathNode, ()> {
    let Some(tok) = tokens.get(*pos) else {
        return Err(());
    };
    *pos += 1;
    match tok {
        Tok::LBrace => Ok(MathNode::Group(parse_sequence(tokens, pos, true, false)?)),
        Tok::Cmd(cmd) => parse_command(cmd, tokens, pos),
        Tok::UprightText(raw) => Ok(MathNode::TextRun(raw.clone())),
        Tok::Text(t) => Ok(classify_text(t)),
        Tok::RBrace | Tok::Caret | Tok::Underscore | Tok::Amp | Tok::RowBreak => Err(()),
    }
}

fn parse_env_name(tokens: &[Tok], pos: &mut usize) -> Result<String, ()> {
    if tokens.get(*pos) != Some(&Tok::LBrace) {
        return Err(());
    }
    *pos += 1;
    let mut name = String::new();
    while let Some(tok) = tokens.get(*pos) {
        *pos += 1;
        match tok {
            Tok::RBrace => return Ok(name),
            Tok::Text(s) => name.push_str(s),
            _ => return Err(()),
        }
    }
    Err(())
}

fn parse_command(cmd: &str, tokens: &[Tok], pos: &mut usize) -> Result<MathNode, ()> {
    match cmd {
        "frac" => {
            let num = Box::new(parse_atom(tokens, pos)?);
            let den = Box::new(parse_atom(tokens, pos)?);
            Ok(MathNode::Frac { num, den })
        }
        "sqrt" => Ok(MathNode::Sqrt(Box::new(parse_atom(tokens, pos)?))),
        "begin" => {
            let env_name = parse_env_name(tokens, pos)?;
            let kind = env_kind_for(&env_name).ok_or(())?;
            let (rows, _) = parse_rows(tokens, pos, Some(&env_name))?;
            Ok(MathNode::Env { kind, rows })
        }
        "text" | "mathrm" | "left" | "right" => parse_atom(tokens, pos),
        "," => Ok(MathNode::Space(0.18)),
        ":" => Ok(MathNode::Space(0.22)),
        ";" => Ok(MathNode::Space(0.28)),
        " " => Ok(MathNode::Space(0.30)),
        "!" => Ok(MathNode::Space(0.0)),
        "quad" => Ok(MathNode::Space(1.0)),
        "qquad" => Ok(MathNode::Space(2.0)),
        other => Ok(MathNode::Op(symbol_for_command(other).to_owned())),
    }
}

fn env_kind_for(name: &str) -> Option<EnvKind> {
    match name {
        "aligned" | "align" | "align*" => Some(EnvKind::Aligned),
        "gathered" | "gather" | "gather*" | "equation" | "equation*" | "split" => {
            Some(EnvKind::Gathered)
        }
        "cases" => Some(EnvKind::Cases),
        "matrix" => Some(EnvKind::Matrix(MatrixDelim::None)),
        "pmatrix" => Some(EnvKind::Matrix(MatrixDelim::Paren)),
        "bmatrix" => Some(EnvKind::Matrix(MatrixDelim::Bracket)),
        "vmatrix" => Some(EnvKind::Matrix(MatrixDelim::Bar)),
        _ => None,
    }
}

fn classify_text(text: &str) -> MathNode {
    if text.chars().all(|c| c.is_ascii_digit() || c == '.')
        && text.chars().any(|c| c.is_ascii_digit())
    {
        MathNode::Number(text.to_owned())
    } else if matches!(
        text,
        "+" | "-" | "=" | "<" | ">" | "(" | ")" | "[" | "]" | "," | "/" | "*"
    ) {
        MathNode::Op(if text == "-" {
            "−".to_owned()
        } else {
            text.to_owned()
        })
    } else {
        MathNode::Ident(text.to_owned())
    }
}

fn symbol_for_command(cmd: &str) -> &str {
    match cmd {
        "alpha" => "α",
        "beta" => "β",
        "gamma" => "γ",
        "delta" => "δ",
        "epsilon" | "varepsilon" => "ε",
        "theta" => "θ",
        "lambda" => "λ",
        "mu" => "μ",
        "pi" => "π",
        "sigma" => "σ",
        "tau" => "τ",
        "phi" | "varphi" => "φ",
        "omega" => "ω",
        "Gamma" => "Γ",
        "Delta" => "Δ",
        "Theta" => "Θ",
        "Lambda" => "Λ",
        "Pi" => "Π",
        "Sigma" => "Σ",
        "Omega" => "Ω",
        "sum" => "∑",
        "prod" => "∏",
        "int" => "∫",
        "infty" => "∞",
        "pm" => "±",
        "mp" => "∓",
        "times" => "×",
        "cdot" => "⋅",
        "div" => "÷",
        "le" | "leq" => "≤",
        "ge" | "geq" => "≥",
        "ne" | "neq" => "≠",
        "approx" => "≈",
        "equiv" => "≡",
        "to" | "rightarrow" => "→",
        "leftarrow" => "←",
        "Rightarrow" => "⇒",
        "in" => "∈",
        "notin" => "∉",
        "subset" => "⊂",
        "cup" => "∪",
        "cap" => "∩",
        "forall" => "∀",
        "exists" => "∃",
        "partial" => "∂",
        "nabla" => "∇",
        other => other,
    }
}

fn layout_seq(nodes: &[MathNode], font_size: f64) -> BoxLayout {
    let mut parts: Vec<BoxLayout> = nodes.iter().map(|n| layout_node(n, font_size)).collect();
    let default_ascent = baseline_from_top(RunKind::Math, font_size);
    let default_descent = font_size * 0.28;
    let max_ascent = parts
        .iter()
        .map(|b| b.baseline)
        .fold(default_ascent, f64::max);
    let max_descent = parts
        .iter()
        .map(|b| (b.height - b.baseline).max(0.0))
        .fold(default_descent, f64::max);
    let mut x = 0.0_f64;
    let mut runs = Vec::new();
    let mut rules = Vec::new();

    for (idx, part) in parts.iter_mut().enumerate() {
        let is_op = nodes
            .get(idx)
            .is_some_and(|n| matches!(n, MathNode::Op(s) if is_spaced_operator(s)));
        if is_op && idx > 0 {
            x += font_size * 0.25;
        }
        let dy = max_ascent - part.baseline;
        part.shift(x, dy);
        runs.append(&mut part.runs);
        rules.append(&mut part.rules);
        x += part.width;
        if is_op {
            x += font_size * 0.25;
        }
    }
    BoxLayout {
        width: x.max(font_size * 0.35),
        height: max_ascent + max_descent,
        baseline: max_ascent,
        runs,
        rules,
    }
}

fn layout_node(node: &MathNode, font_size: f64) -> BoxLayout {
    match node {
        MathNode::Ident(s) => leaf_box(s, font_size, true),
        MathNode::Number(s) | MathNode::Op(s) | MathNode::TextRun(s) => {
            leaf_box(s, font_size, false)
        }
        MathNode::Space(em) => BoxLayout {
            width: em * font_size,
            height: font_size,
            baseline: baseline_from_top(RunKind::Math, font_size),
            runs: Vec::new(),
            rules: Vec::new(),
        },
        MathNode::Group(inner) => layout_seq(inner, font_size),
        MathNode::Frac { num, den } => layout_frac(num, den, font_size),
        MathNode::Sqrt(inner) => layout_sqrt(inner, font_size),
        MathNode::Script { base, sup, sub } => {
            layout_script(base, sup.as_deref(), sub.as_deref(), font_size)
        }
        MathNode::Env { kind, rows } => layout_env(*kind, rows, font_size),
    }
}

fn layout_env(kind: EnvKind, rows: &[MathRow], font_size: f64) -> BoxLayout {
    let (mut grid, col_widths) = measure_env_grid(rows, font_size);
    let col_offsets = compute_env_col_offsets(kind, &col_widths, font_size);
    let content_w = col_offsets
        .last()
        .zip(col_widths.last())
        .map_or(font_size * 0.4, |(off, w)| off + w);
    let (left_delim, right_delim) = env_delimiters(kind);
    let delim_pad = if left_delim.is_some() {
        font_size * 0.72
    } else {
        0.0
    };
    let right_pad = if right_delim.is_some() {
        font_size * 0.72
    } else {
        0.0
    };

    let row_gap = font_size * 0.42;
    let mut cursor_y = 0.0_f64;
    let mut runs = Vec::new();
    let mut rules = Vec::new();

    for (r_idx, row) in grid.iter_mut().enumerate() {
        if r_idx > 0 {
            cursor_y += row_gap;
        }
        let geom = EnvRowGeom {
            kind,
            font_size,
            delim_pad,
            content_w,
            cursor_y,
            col_offsets: &col_offsets,
            col_widths: &col_widths,
        };
        cursor_y += place_env_row(row, geom, &mut runs, &mut rules);
    }

    let total_h = cursor_y.max(font_size * 1.15);
    let total_w = delim_pad + content_w + right_pad;
    let baseline = total_h * 0.5 + font_size * 0.28;

    if let Some(ld) = left_delim {
        push_tall_delim(&mut runs, ld, 0.0, total_h, font_size);
    }
    if let Some(rd) = right_delim {
        push_tall_delim(
            &mut runs,
            rd,
            delim_pad + content_w + 2.0,
            total_h,
            font_size,
        );
    }

    BoxLayout {
        width: total_w,
        height: total_h,
        baseline,
        runs,
        rules,
    }
}

#[derive(Clone, Copy)]
struct EnvRowGeom<'a> {
    kind: EnvKind,
    font_size: f64,
    delim_pad: f64,
    content_w: f64,
    cursor_y: f64,
    col_offsets: &'a [f64],
    col_widths: &'a [f64],
}

fn measure_env_grid(rows: &[MathRow], font_size: f64) -> (Vec<Vec<BoxLayout>>, Vec<f64>) {
    let grid: Vec<Vec<BoxLayout>> = rows
        .iter()
        .map(|row| {
            row.iter()
                .map(|cell| {
                    if cell.is_empty() {
                        empty_box(font_size)
                    } else {
                        layout_seq(cell, font_size)
                    }
                })
                .collect()
        })
        .collect();
    let col_count = grid.iter().map(Vec::len).max().unwrap_or(0);
    let mut col_widths = vec![0.0_f64; col_count];
    for row in &grid {
        for (c, cell) in row.iter().enumerate() {
            if let Some(slot) = col_widths.get_mut(c) {
                *slot = slot.max(cell.width);
            }
        }
    }
    (grid, col_widths)
}

fn place_env_row(
    row: &mut [BoxLayout],
    geom: EnvRowGeom<'_>,
    runs: &mut Vec<MathRun>,
    rules: &mut Vec<MathRule>,
) -> f64 {
    let row_ascent = row
        .iter()
        .map(|b| b.baseline)
        .fold(baseline_from_top(RunKind::Math, geom.font_size), f64::max);
    let row_descent = row
        .iter()
        .map(|b| (b.height - b.baseline).max(0.0))
        .fold(geom.font_size * 0.28, f64::max);
    let center_shift = if geom.kind == EnvKind::Gathered && row.len() == 1 {
        let single_w = row.first().map_or(0.0, |b| b.width);
        (geom.content_w - single_w) * 0.5
    } else {
        0.0
    };

    for (c_idx, cell) in row.iter_mut().enumerate() {
        let col_x = geom.col_offsets.get(c_idx).copied().unwrap_or(0.0);
        let col_w = geom.col_widths.get(c_idx).copied().unwrap_or(cell.width);
        let align_dx = env_cell_align_dx(geom.kind, c_idx, col_w, cell.width);
        let x = geom.delim_pad + center_shift + col_x + align_dx;
        let dy = geom.cursor_y + (row_ascent - cell.baseline);
        cell.shift(x, dy);
        runs.append(&mut cell.runs);
        rules.append(&mut cell.rules);
    }
    row_ascent + row_descent
}

fn empty_box(font_size: f64) -> BoxLayout {
    let baseline = baseline_from_top(RunKind::Math, font_size);
    BoxLayout {
        width: 0.0,
        height: baseline + font_size * 0.28,
        baseline,
        runs: Vec::new(),
        rules: Vec::new(),
    }
}

fn compute_env_col_offsets(kind: EnvKind, col_widths: &[f64], font_size: f64) -> Vec<f64> {
    let mut offsets = Vec::with_capacity(col_widths.len());
    let mut x = 0.0_f64;
    for (c, &w) in col_widths.iter().enumerate() {
        if c > 0 {
            x += match kind {
                EnvKind::Aligned => {
                    if c % 2 == 1 {
                        font_size * 0.22
                    } else {
                        font_size * 1.4
                    }
                }
                EnvKind::Cases => font_size * 1.0,
                EnvKind::Gathered | EnvKind::Matrix(_) => font_size * 0.8,
            };
        }
        offsets.push(x);
        x += w;
    }
    offsets
}

fn env_cell_align_dx(kind: EnvKind, col_idx: usize, col_w: f64, cell_w: f64) -> f64 {
    match kind {
        EnvKind::Aligned => {
            if col_idx % 2 == 0 {
                (col_w - cell_w).max(0.0)
            } else {
                0.0
            }
        }
        EnvKind::Cases => 0.0,
        EnvKind::Gathered | EnvKind::Matrix(_) => (col_w - cell_w).max(0.0) * 0.5,
    }
}

fn env_delimiters(kind: EnvKind) -> (Option<&'static str>, Option<&'static str>) {
    match kind {
        EnvKind::Cases => (Some("{"), None),
        EnvKind::Matrix(MatrixDelim::Paren) => (Some("("), Some(")")),
        EnvKind::Matrix(MatrixDelim::Bracket) => (Some("["), Some("]")),
        EnvKind::Matrix(MatrixDelim::Bar) => (Some("|"), Some("|")),
        EnvKind::Aligned | EnvKind::Gathered | EnvKind::Matrix(MatrixDelim::None) => (None, None),
    }
}

fn push_tall_delim(runs: &mut Vec<MathRun>, sym: &str, x: f64, total_h: f64, font_size: f64) {
    let delim_size = (total_h * 0.82).clamp(font_size * 1.15, font_size * 2.6);
    let y = (total_h - delim_size) * 0.5;
    let width = measure_text(sym, RunKind::Math, delim_size, false, false);
    runs.push(MathRun {
        x,
        y,
        width,
        height: delim_size,
        font_size: delim_size,
        text: sym.to_owned(),
        italic: false,
        is_mono: false,
    });
}

fn leaf_box(text: &str, font_size: f64, italic: bool) -> BoxLayout {
    let advance = measure_text(text, RunKind::Math, font_size, false, italic);
    let italic_pad = math_italic_correction(text, font_size, italic);
    let width = (advance + italic_pad).max(font_size * 0.28);
    let baseline = baseline_from_top(RunKind::Math, font_size);
    let height = baseline + font_size * 0.28;
    BoxLayout {
        width,
        height,
        baseline,
        runs: vec![MathRun {
            x: 0.0,
            y: 0.0,
            width,
            height: font_size,
            font_size,
            text: text.to_owned(),
            italic,
            is_mono: false,
        }],
        rules: Vec::new(),
    }
}

fn layout_frac(num: &MathNode, den: &MathNode, font_size: f64) -> BoxLayout {
    let inner_size = (font_size * 0.82).max(9.5);
    let mut top = layout_node(num, inner_size);
    let mut bot = layout_node(den, inner_size);
    let pad = 3.0;
    let width = top.width.max(bot.width) + pad * 2.0;
    let gap = 2.0;
    let bar_h = 1.1;

    top.shift((width - top.width) * 0.5, 0.0);
    let bar_y = top.height + gap;
    bot.shift((width - bot.width) * 0.5, bar_y + bar_h + gap);

    let mut runs = top.runs;
    runs.extend(bot.runs);
    let mut rules = top.rules;
    rules.extend(bot.rules);
    rules.push(MathRule {
        x: 1.0,
        y: bar_y,
        width: width - 2.0,
        thickness: bar_h,
    });
    let height = bar_y + bar_h + gap + bot.height;
    BoxLayout {
        width,
        height,
        baseline: bar_y + bar_h * 0.5 + font_size * 0.28,
        runs,
        rules,
    }
}

fn layout_sqrt(inner: &MathNode, font_size: f64) -> BoxLayout {
    let mut content = layout_node(inner, font_size);
    let rad_w = measure_text("√", RunKind::Math, font_size * 1.04, false, false);
    let top_pad = 2.5;
    content.shift(rad_w + 1.5, top_pad);
    let mut runs = vec![MathRun {
        x: 0.0,
        y: top_pad,
        width: rad_w,
        height: font_size * 1.04,
        font_size: font_size * 1.04,
        text: "√".to_owned(),
        italic: false,
        is_mono: false,
    }];
    runs.extend(content.runs);
    let mut rules = content.rules;
    rules.push(MathRule {
        x: rad_w,
        y: 1.0,
        width: content.width + 2.5,
        thickness: 1.1,
    });
    BoxLayout {
        width: rad_w + content.width + 4.0,
        height: content.height + top_pad,
        baseline: content.baseline + top_pad,
        runs,
        rules,
    }
}

fn layout_script(
    base: &MathNode,
    upper: Option<&MathNode>,
    lower: Option<&MathNode>,
    font_size: f64,
) -> BoxLayout {
    let mut base_box = layout_node(base, font_size);
    let script_size = (font_size * 0.68).max(9.0);
    let mut upper_box = upper.map(|n| layout_node(n, script_size));
    let mut lower_box = lower.map(|n| layout_node(n, script_size));

    // Place superscript baseline 0.42em above base baseline (TeX rule), shifting down only as needed.
    let sup_raw_y = upper_box
        .as_ref()
        .map(|ub| base_box.baseline - font_size * 0.42 - ub.baseline);
    let extra_top = sup_raw_y.map_or(0.0, |y| (-y).max(0.0));

    base_box.shift(0.0, extra_top);
    let base_baseline = base_box.baseline + extra_top;
    let x_script = base_box.width + font_size * 0.03;

    let mut script_w = 0.0_f64;
    let mut total_h = base_box.height + extra_top;
    let mut runs = base_box.runs;
    let mut rules = base_box.rules;

    if let (Some(mut ub), Some(raw_y)) = (upper_box.take(), sup_raw_y) {
        ub.shift(x_script, raw_y + extra_top);
        script_w = script_w.max(ub.width);
        total_h = total_h.max(raw_y + extra_top + ub.height);
        runs.extend(ub.runs);
        rules.extend(ub.rules);
    }
    if let Some(mut lb) = lower_box.take() {
        let sub_y = base_baseline + font_size * 0.22 - lb.baseline;
        lb.shift(x_script, sub_y);
        script_w = script_w.max(lb.width);
        total_h = total_h.max(sub_y + lb.height);
        runs.extend(lb.runs);
        rules.extend(lb.rules);
    }

    BoxLayout {
        width: x_script + script_w,
        height: total_h,
        baseline: base_baseline,
        runs,
        rules,
    }
}

fn is_spaced_operator(s: &str) -> bool {
    matches!(
        s,
        "+" | "−"
            | "="
            | "<"
            | ">"
            | "≤"
            | "≥"
            | "≠"
            | "≈"
            | "≡"
            | "→"
            | "←"
            | "⇒"
            | "±"
            | "×"
            | "÷"
    )
}

fn speak_seq(nodes: &[MathNode]) -> String {
    nodes
        .iter()
        .map(speak_node)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn speak_node(node: &MathNode) -> String {
    match node {
        MathNode::Ident(s) | MathNode::Number(s) | MathNode::TextRun(s) => s.clone(),
        MathNode::Space(_) => String::new(),
        MathNode::Op(s) => speak_operator(s).to_owned(),
        MathNode::Group(inner) => speak_seq(inner),
        MathNode::Frac { num, den } => {
            format!("fraction {} over {}", speak_node(num), speak_node(den))
        }
        MathNode::Sqrt(inner) => format!("square root of {}", speak_node(inner)),
        MathNode::Script { base, sup, sub } => speak_script(base, sup.as_deref(), sub.as_deref()),
        MathNode::Env { rows, .. } => rows
            .iter()
            .map(|row| {
                row.iter()
                    .map(|cell| speak_seq(cell))
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("; "),
    }
}

fn speak_script(base: &MathNode, upper: Option<&MathNode>, lower: Option<&MathNode>) -> String {
    let mut out = speak_node(base);
    if let Some(s) = lower {
        out.push_str(" sub ");
        out.push_str(&speak_node(s));
    }
    if let Some(s) = upper {
        let spoken = speak_node(s);
        if spoken == "2" {
            out.push_str(" squared");
        } else if spoken == "3" {
            out.push_str(" cubed");
        } else {
            out.push_str(" to the power of ");
            out.push_str(&spoken);
        }
    }
    out
}

fn speak_operator(op: &str) -> &str {
    match op {
        "+" => "plus",
        "−" | "-" => "minus",
        "=" => "equals",
        "×" | "⋅" => "times",
        "÷" => "divided by",
        "±" => "plus or minus",
        "≤" => "less than or equal to",
        "≥" => "greater than or equal to",
        "≠" => "not equal to",
        "≈" => "approximately equals",
        "→" => "to",
        "∞" => "infinity",
        "∑" => "sum",
        "∫" => "integral",
        other => other,
    }
}

fn mathml_seq(nodes: &[MathNode]) -> String {
    nodes.iter().map(mathml_node).collect::<String>()
}

fn mathml_node(node: &MathNode) -> String {
    match node {
        MathNode::Ident(s) => format!("<mi>{}</mi>", escape_xml(s)),
        MathNode::Number(s) => format!("<mn>{}</mn>", escape_xml(s)),
        MathNode::Op(s) => format!("<mo>{}</mo>", escape_xml(s)),
        MathNode::TextRun(s) => format!("<mtext>{}</mtext>", escape_xml(s)),
        MathNode::Space(_) => "<mspace width=\"0.3em\"/>".to_owned(),
        MathNode::Group(inner) => format!("<mrow>{}</mrow>", mathml_seq(inner)),
        MathNode::Frac { num, den } => {
            format!("<mfrac>{}{}</mfrac>", mathml_node(num), mathml_node(den))
        }
        MathNode::Sqrt(inner) => format!("<msqrt>{}</msqrt>", mathml_node(inner)),
        MathNode::Script { base, sup, sub } => match (sub, sup) {
            (Some(sb), Some(sp)) => format!(
                "<msubsup>{}{}{}</msubsup>",
                mathml_node(base),
                mathml_node(sb),
                mathml_node(sp)
            ),
            (None, Some(sp)) => format!("<msup>{}{}</msup>", mathml_node(base), mathml_node(sp)),
            (Some(sb), None) => format!("<msub>{}{}</msub>", mathml_node(base), mathml_node(sb)),
            (None, None) => mathml_node(base),
        },
        MathNode::Env { rows, .. } => {
            let mut out = String::from("<mtable>");
            for row in rows {
                out.push_str("<mtr>");
                for cell in row {
                    out.push_str("<mtd>");
                    out.push_str(&mathml_seq(cell));
                    out.push_str("</mtd>");
                }
                out.push_str("</mtr>");
            }
            out.push_str("</mtable>");
            out
        }
    }
}

fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
