pub mod classifier;
pub mod service;

pub use classifier::{
    classify_diff_file, is_image_path, is_lfs_pointer_bytes, is_lfs_pointer_patch,
    ClassificationInput, ClassificationResult, IMAGE_EXTENSIONS, LARGE_CHANGED_LINES,
    LARGE_FILE_BYTES, MINIFIED_LINE_CHARS,
};
pub use service::{
    compute_untracked_large_sha256, get_all_dirty_diff, get_worktree_diff,
    load_oversized_file_diff, parse_diff_raw_z, parse_unified_hunks, synthesize_untracked_patch,
    validate_git_ref, validate_rel_file_path,
};
