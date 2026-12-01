use crate::ephemeral::ResolvedDraft;
use crate::ephemeral_spring::{
    POS_EPS, POS_VEL_EPS, SmoothedEndpoint, SpringScalar, TELEPORT_SNAP_DIST, rect_is_finite,
};
use canvas_math::Rect;
use canvas_schema::{DraftRectKind, EphemeralDraft, InkStroke};

const WET_INK_SETTLE_EPS: f64 = 0.02;

#[derive(Debug, Clone)]
pub enum SmoothedDraft {
    WetInk {
        stroke: InkStroke,
        revealed: f64,
    },
    RectPreview {
        rect_kind: DraftRectKind,
        x: SpringScalar,
        y: SpringScalar,
        w: SpringScalar,
        h: SpringScalar,
    },
    ConnectorPreview {
        start: SmoothedEndpoint,
        end: SmoothedEndpoint,
    },
}

impl SmoothedDraft {
    fn from_incoming(draft: EphemeralDraft) -> Option<Self> {
        match draft {
            EphemeralDraft::WetInk { stroke } => {
                let revealed = if stroke.points.is_empty() { 0.0 } else { 1.0 };
                Some(Self::WetInk { stroke, revealed })
            }
            EphemeralDraft::RectPreview { bounds, rect_kind } => {
                rect_is_finite(bounds).then_some(Self::RectPreview {
                    rect_kind,
                    x: SpringScalar::snapped(bounds.x),
                    y: SpringScalar::snapped(bounds.y),
                    w: SpringScalar::snapped(bounds.width),
                    h: SpringScalar::snapped(bounds.height),
                })
            }
            EphemeralDraft::ConnectorPreview { start, end } => Some(Self::ConnectorPreview {
                start: SmoothedEndpoint::from_incoming(&start, None),
                end: SmoothedEndpoint::from_incoming(&end, None),
            }),
        }
    }

    #[expect(clippy::cast_precision_loss, reason = "stroke point count to f64")]
    pub fn update(slot: &mut Option<Self>, incoming: Option<EphemeralDraft>) {
        let Some(draft) = incoming else {
            *slot = None;
            return;
        };
        match (slot.as_mut(), draft) {
            (Some(Self::WetInk { stroke, revealed }), EphemeralDraft::WetInk { stroke: next })
                if stroke.created_at_ms == next.created_at_ms && *revealed >= 1.0 =>
            {
                let len = (next.points.len() as f64).max(1.0);
                *revealed = revealed.clamp(1.0, len);
                *stroke = next;
            }
            (
                Some(Self::RectPreview {
                    rect_kind,
                    x,
                    y,
                    w,
                    h,
                }),
                EphemeralDraft::RectPreview {
                    bounds,
                    rect_kind: next_kind,
                },
            ) if *rect_kind == next_kind && rect_is_finite(bounds) => {
                x.set_target(bounds.x, TELEPORT_SNAP_DIST);
                y.set_target(bounds.y, TELEPORT_SNAP_DIST);
                w.set_target(bounds.width, TELEPORT_SNAP_DIST);
                h.set_target(bounds.height, TELEPORT_SNAP_DIST);
            }
            (
                Some(Self::ConnectorPreview { start, end }),
                EphemeralDraft::ConnectorPreview {
                    start: next_s,
                    end: next_e,
                },
            ) => {
                start.update(&next_s);
                end.update(&next_e);
            }
            (_, other) => *slot = Self::from_incoming(other),
        }
    }

    #[expect(clippy::cast_precision_loss, reason = "stroke point count to f64")]
    pub fn step(&mut self, dt: f64, exp: f64, chase: f64) -> bool {
        match self {
            Self::WetInk { stroke, revealed } => {
                let target = stroke.points.len() as f64;
                let remaining = target - *revealed;
                if remaining <= 1e-6 {
                    return false;
                }
                let next = *revealed + remaining * chase;
                *revealed = if target - next <= WET_INK_SETTLE_EPS {
                    target
                } else {
                    next
                };
                true
            }
            Self::RectPreview { x, y, w, h, .. } => {
                let mut moved = false;
                moved |= x.step(dt, exp, (POS_EPS, POS_VEL_EPS));
                moved |= y.step(dt, exp, (POS_EPS, POS_VEL_EPS));
                moved |= w.step(dt, exp, (POS_EPS, POS_VEL_EPS));
                moved |= h.step(dt, exp, (POS_EPS, POS_VEL_EPS));
                moved
            }
            Self::ConnectorPreview { start, end } => {
                let ms = start.step(dt, exp);
                let me = end.step(dt, exp);
                ms || me
            }
        }
    }

    #[must_use]
    pub fn resolved(&self) -> ResolvedDraft<'_> {
        match self {
            Self::WetInk { stroke, revealed } => ResolvedDraft::WetInk {
                stroke,
                revealed: *revealed,
            },
            Self::RectPreview {
                rect_kind,
                x,
                y,
                w,
                h,
            } => ResolvedDraft::RectPreview {
                bounds: Rect::new(x.cur, y.cur, w.cur.max(0.0), h.cur.max(0.0)),
                rect_kind: *rect_kind,
            },
            Self::ConnectorPreview { start, end } => ResolvedDraft::ConnectorPreview {
                start: start.current(),
                end: end.current(),
            },
        }
    }
}
