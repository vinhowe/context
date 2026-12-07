//! Native GPU packing for `FigJam`-style `NodeKind::LinkUnfurl` preview cards (`Small` and `Big`).

use super::ViewportPacker;
use super::inline_cache::InlineRole;
use super::shapes::{border_oklch, foreground_oklch, muted_foreground_oklch};
use super::text_emit::{InlineDraw, wrap_inline_lines};
use crate::card_links::pack_local_blob_image;
use crate::frame::{push_rect_op, safe_linear_srgb, surface_oklch};
use crate::geometry::node_local_to_world;
use canvas_layout::{RunKind, baseline_from_top_for_font, extract_http_host};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{BlobHash, LinkUnfurlSize, TextFont};
use canvas_sync::TextCrdt;

pub(super) struct LinkUnfurlPayload<'a> {
    pub(super) url: &'a str,
    pub(super) title: Option<&'a str>,
    pub(super) description: Option<&'a str>,
    pub(super) provider: Option<&'a str>,
    pub(super) favicon_blob: Option<&'a BlobHash>,
    pub(super) favicon_mime: Option<&'a str>,
    pub(super) thumbnail_blob: Option<&'a BlobHash>,
    pub(super) thumbnail_mime: Option<&'a str>,
    pub(super) size: LinkUnfurlSize,
}

const FOOTER_HEIGHT: f64 = 28.0;
const CARD_PAD: f64 = 12.0;

impl<T: TextCrdt> ViewportPacker<'_, T> {
    pub(super) fn pack_link_unfurl_kind(
        &mut self,
        pose: (Rect, f64),
        kind: &canvas_schema::NodeKind,
    ) {
        let canvas_schema::NodeKind::LinkUnfurl {
            url,
            title,
            description,
            provider,
            favicon_blob,
            favicon_mime,
            thumbnail_blob,
            thumbnail_mime,
            size,
        } = kind
        else {
            return;
        };
        self.pack_link_unfurl_node(
            pose,
            &LinkUnfurlPayload {
                url,
                title: title.as_deref(),
                description: description.as_deref(),
                provider: provider.as_deref(),
                favicon_blob: favicon_blob.as_ref(),
                favicon_mime: favicon_mime.as_deref(),
                thumbnail_blob: thumbnail_blob.as_ref(),
                thumbnail_mime: thumbnail_mime.as_deref(),
                size: *size,
            },
        );
    }

    pub(super) fn pack_link_unfurl_node(&mut self, pose: (Rect, f64), u: &LinkUnfurlPayload<'_>) {
        let (bounds, rot) = pose;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        push_rect_op(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            bounds,
            rot,
            surface_oklch(self.env.is_dark),
            12.0,
            1.0,
            self.env.camera,
        );
        if bounds.width * zoom < 32.0 || bounds.height * zoom < 24.0 {
            return;
        }
        let host = extract_http_host(u.url);
        let pad = CARD_PAD.min(bounds.width * 0.1).min(bounds.height * 0.15);
        match u.size {
            LinkUnfurlSize::Small => self.pack_small_unfurl(pose, pad, u, host.as_deref()),
            LinkUnfurlSize::Big => self.pack_big_unfurl(pose, pad, u, host.as_deref()),
        }
    }

    fn pack_small_unfurl(
        &mut self,
        pose: (Rect, f64),
        pad: f64,
        u: &LinkUnfurlPayload<'_>,
        host: Option<&str>,
    ) {
        let (bounds, _) = pose;
        let inner_w = (bounds.width - pad * 2.0).max(0.0);
        let mut text_w = inner_w;
        if let (Some(blob), Some(mime)) = (u.thumbnail_blob, u.thumbnail_mime)
            && bounds.width >= 180.0
            && bounds.height >= 64.0
        {
            let thumb_s = (bounds.height - pad * 2.0).clamp(44.0, 88.0);
            let thumb_rect = Rect::new(
                bounds.width - pad - thumb_s,
                (bounds.height - thumb_s) * 0.5,
                thumb_s,
                thumb_s,
            );
            let _ = pack_local_blob_image(
                (pose, thumb_rect),
                (&blob.0, mime),
                8.0,
                self.env,
                self.bufs,
            );
            text_w = (inner_w - thumb_s - 12.0).max(0.0);
        }
        let footer_top = (bounds.height - FOOTER_HEIGHT).max(pad);
        let text_avail_h = (footer_top - pad - 2.0).max(0.0);
        if text_w > 12.0 && text_avail_h >= 16.0 {
            let has_desc = u.description.is_some_and(|s| !s.trim().is_empty());
            let title_max = if has_desc { 1 } else { 2 };
            let _ = self.pack_unfurl_text_block(
                pose,
                (pad, pad, text_w, text_avail_h),
                u,
                (host, title_max, 1),
            );
        }
        self.pack_unfurl_footer(pose, (pad, text_w, footer_top), u, (host, false));
    }

    fn pack_big_unfurl(
        &mut self,
        pose: (Rect, f64),
        pad: f64,
        u: &LinkUnfurlPayload<'_>,
        host: Option<&str>,
    ) {
        let (bounds, _) = pose;
        let inner_w = (bounds.width - pad * 2.0).max(0.0);
        let mut cur_y = pad;
        if let (Some(blob), Some(mime)) = (u.thumbnail_blob, u.thumbnail_mime)
            && bounds.height >= 160.0
            && inner_w >= 80.0
        {
            let thumb_h = ((bounds.height - FOOTER_HEIGHT - pad * 3.0) * 0.56).clamp(56.0, 176.0);
            let thumb_rect = Rect::new(pad, cur_y, inner_w, thumb_h);
            let _ = pack_local_blob_image(
                (pose, thumb_rect),
                (&blob.0, mime),
                8.0,
                self.env,
                self.bufs,
            );
            cur_y += thumb_h + 10.0;
        }
        let footer_top = (bounds.height - FOOTER_HEIGHT).max(cur_y);
        let text_avail_h = (footer_top - cur_y - 4.0).max(0.0);
        if inner_w > 12.0 && text_avail_h >= 16.0 {
            let _ = self.pack_unfurl_text_block(
                pose,
                (pad, cur_y, inner_w, text_avail_h),
                u,
                (host, 2, 3),
            );
        }
        self.pack_unfurl_footer(pose, (pad, inner_w, footer_top), u, (host, true));
    }

    fn pack_unfurl_text_block(
        &mut self,
        pose: (Rect, f64),
        area: (f64, f64, f64, f64),
        u: &LinkUnfurlPayload<'_>,
        opts: (Option<&str>, usize, usize),
    ) -> f64 {
        let (bounds, rot) = pose;
        let (pad, mut y, inner_w, avail_h) = area;
        let (host, title_cap, desc_cap) = opts;
        let title_text = u
            .title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(host)
            .unwrap_or(u.url);
        let title_px = 14.0_f64;
        let title_lh = title_px * 1.32;
        let title_max_lines = if avail_h >= title_lh * 2.0 {
            title_cap
        } else {
            1
        };
        let title_lines = wrap_inline_lines(
            title_text,
            (inner_w / title_px, title_max_lines),
            (
                InlineRole::SansMedium,
                self.env.scene.layout,
                &mut self.bufs.inline_cache,
            ),
        );
        let fg = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let title_base = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, title_px);
        for line in title_lines.iter() {
            let origin = node_local_to_world(Vec2::new(pad, y + title_base), bounds, rot);
            self.emit_inline_text(&InlineDraw {
                text: line,
                role: InlineRole::SansMedium,
                origin,
                rot,
                font_world: title_px,
                max_width_world: Some(inner_w),
                center_x: false,
                color: fg,
            });
            y += title_lh;
        }

        if let Some(desc) = u.description.map(str::trim).filter(|s| !s.is_empty()) {
            y += 4.0;
            let rem_h = (area.1 + avail_h - y).max(0.0);
            let desc_px = 12.0_f64;
            let desc_lh = desc_px * 1.35;
            if rem_h >= desc_lh {
                #[expect(clippy::cast_possible_truncation, reason = "small positive line cap")]
                #[expect(clippy::cast_sign_loss, reason = "rem_h >= desc_lh > 0")]
                let max_desc_lines = ((rem_h / desc_lh).floor() as usize).clamp(1, desc_cap);
                let desc_lines = wrap_inline_lines(
                    desc,
                    (inner_w / desc_px, max_desc_lines),
                    (
                        InlineRole::SansRegular,
                        self.env.scene.layout,
                        &mut self.bufs.inline_cache,
                    ),
                );
                let muted_fg = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
                let desc_base = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, desc_px);
                for line in desc_lines.iter() {
                    let origin = node_local_to_world(Vec2::new(pad, y + desc_base), bounds, rot);
                    self.emit_inline_text(&InlineDraw {
                        text: line,
                        role: InlineRole::SansRegular,
                        origin,
                        rot,
                        font_world: desc_px,
                        max_width_world: Some(inner_w),
                        center_x: false,
                        color: muted_fg,
                    });
                    y += desc_lh;
                }
            }
        }
        y
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU footer f32")]
    fn pack_unfurl_footer(
        &mut self,
        pose: (Rect, f64),
        layout: (f64, f64, f64),
        u: &LinkUnfurlPayload<'_>,
        opts: (Option<&str>, bool),
    ) {
        let (bounds, rot) = pose;
        let (pad, inner_w, footer_top) = layout;
        let (host, draw_divider) = opts;
        if bounds.height < FOOTER_HEIGHT + 8.0 || inner_w < 24.0 {
            return;
        }
        if draw_divider {
            let zoom = Camera::clamped_zoom(self.env.camera.zoom);
            let div_col = safe_linear_srgb(border_oklch(self.env.is_dark));
            self.emit_card_sub_rect(
                pose,
                Rect::new(pad, footer_top, inner_w, (1.0 / zoom).max(0.75)),
                (div_col, 0.0, 0.0, 0.0),
            );
        }

        let icon_size = 14.0_f64;
        let icon_y = footer_top + (FOOTER_HEIGHT - icon_size) * 0.5;
        let icon_rect = Rect::new(pad, icon_y, icon_size, icon_size);
        let drew_icon = if let (Some(blob), Some(mime)) = (u.favicon_blob, u.favicon_mime) {
            pack_local_blob_image(
                (pose, icon_rect),
                (&blob.0, mime),
                (icon_size * 0.22) as f32,
                self.env,
                self.bufs,
            )
        } else if let Some(h) = host {
            crate::card_links::try_pack_inline_favicon(pose, icon_rect, h, self.env, self.bufs)
        } else {
            false
        };
        if !drew_icon {
            let dot_col = safe_linear_srgb(Oklch::new(
                if self.env.is_dark { 0.72 } else { 0.45 },
                0.12,
                250.0,
                0.35,
            ));
            self.emit_card_sub_rect(
                pose,
                icon_rect,
                (dot_col, (icon_size * 0.3) as f32, 0.0, 0.0),
            );
        }

        let label = u
            .provider
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(host)
            .unwrap_or(u.url);
        let font_px = 11.5_f64;
        let text_x = pad + icon_size + 6.0;
        let text_w = (inner_w - icon_size - 6.0).max(0.0);
        if text_w > 8.0 {
            let base = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_px);
            let text_y = footer_top + (FOOTER_HEIGHT - font_px) * 0.5 + base;
            let origin = node_local_to_world(Vec2::new(text_x, text_y), bounds, rot);
            let link_col = safe_linear_srgb(if self.env.is_dark {
                Oklch::new(0.75, 0.12, 248.0, 1.0)
            } else {
                Oklch::new(0.46, 0.14, 252.0, 1.0)
            });
            self.emit_inline_text(&InlineDraw {
                text: label,
                role: InlineRole::SansRegular,
                origin,
                rot,
                font_world: font_px,
                max_width_world: Some(text_w),
                center_x: false,
                color: link_col,
            });
        }
    }
}
