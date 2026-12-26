pub mod save_guard;

pub use save_guard::{
    detect_line_ending, encode_line_endings, normalize_to_lf, open_inline_edit, save_inline_edit,
    FileIdentity, MAX_INLINE_EDIT_BYTES,
};
