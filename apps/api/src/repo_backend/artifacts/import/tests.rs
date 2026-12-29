use super::*;
use crate::repo_backend::artifacts::tests::serve_git;
use serde_json::{json, Value};

const BOOK: &str = r#"{
  "nbformat":4,"nbformat_minor":5,
  "metadata":{"language_info":{"name":"julia"},"opaque":"private metadata"},
  "cells":[{"cell_type":"code","id":"calculation","execution_count":2,
    "metadata":{},"source":["1+1"],"outputs":[
      {"output_type":"display_data","metadata":{},
       "data":{"text/plain":"2","text/html":"<script>opaque()</script>"}}]}]
}
"#;

fn batch(paths: &[&str], head: Option<&str>) -> ImportNotebooks {
    ImportNotebooks {
        expected_repo_id: "rp_01hkz3700yt46snfewzpakeyj4".into(),
        expected_head: head.map(str::to_owned),
        message: " Import notebooks ".to_owned(),
        files: paths
            .iter()
            .map(|path| NotebookUpload {
                path: path.to_string(),
                content: BOOK.to_string(),
            })
            .collect(),
    }
}

#[test]
fn validates_every_upload_before_provisioning() {
    for bad in [
        &[][..],
        &["/a.ipynb"],
        &["../a.ipynb"],
        &[".Git/a.ipynb"],
        &["a.md"],
        &["a.ipynb", "a.ipynb"],
        &["a.ipynb/sub/b.ipynb", "a.ipynb"],
        &["file.ipynb"; MAX_FILES + 1],
    ] {
        assert!(batch(bad, None).validate().is_err(), "{bad:?}");
    }
    assert!(batch(&["notes/計算.IPYNB"], Some("bad"))
        .validate()
        .is_err());
    let mut input = batch(&["a.ipynb", "b.ipynb"], None);
    input.message = "foo\nbar".into();
    assert!(input.validate().is_err());
    input.message = "import".into();
    for bad in [
        "not json",
        r#"{"nbformat":3,"cells":[]}"#,
        r#"{"nbformat":4,"cells":[{}]}"#,
    ] {
        input.files[1].content = bad.into();
        assert!(input.validate().is_err());
    }
    input.files[1].content =
        format!("{BOOK}{}", " ".repeat(MAX_NOTEBOOK_BYTES));
    assert!(input.validate().is_err());
    let overwrite = json!({
        "expected_repo_id": input.expected_repo_id, "message":"import",
        "files":[{"path":"x.ipynb","content":BOOK,"overwrite":true}]
    });
    assert!(serde_json::from_value::<ImportNotebooks>(overwrite).is_err());
}

#[test]
fn existing_directories_links_and_regular_files_cannot_be_replaced() {
    let temp = tempfile::tempdir().unwrap();
    let repo = Repository::init_bare(temp.path()).unwrap();
    let blob = repo.blob(BOOK.as_bytes()).unwrap();
    let empty = repo.treebuilder(None).unwrap().write().unwrap();
    let mut root = repo.treebuilder(None).unwrap();
    root.insert("alias.ipynb", blob, 0o120000).unwrap();
    root.insert("notes.ipynb", empty, 0o040000).unwrap();
    root.insert("README.md", blob, 0o100644).unwrap();
    let tree = repo.find_tree(root.write().unwrap()).unwrap();
    for path in [
        "alias.ipynb",
        "alias.ipynb/nested/b.ipynb",
        "README.md/child.ipynb",
        "notes.ipynb",
    ] {
        assert!(
            matches!(
                ensure_vacant(&tree, path),
                Err(Error::Conflict { .. })
            ),
            "{path}"
        );
    }
    ensure_vacant(&tree, "notes.ipynb/nested/file.ipynb").unwrap();
}

#[tokio::test]
async fn one_commit_preserves_blobs_and_rejects_partial_or_stale_batches() {
    let temp = tempfile::tempdir().unwrap();
    let (git, server) = serve_git(temp.path()).await;
    run_git(move || {
        let import = |batch: ImportNotebooks| {
            let expected = batch.validate()?;
            git.import_notebooks(batch, expected)
        };
        let first = import(batch(
            &["notes/計算.IPYNB", "notes/other.ipynb", "projects/a.ipynb"],
            None,
        ))?;
        let next = git.fetch()?;
        let head = next.head.unwrap();
        let commit = next.repo.find_commit(head).unwrap();
        assert_eq!(commit.parent_count(), 0);
        assert_eq!(commit.message(), Some("Import notebooks"));
        assert_eq!(head.to_string(), first.head);
        assert_eq!(first.files.len(), 3);
        for (path, oid) in &first.files {
            let (_, blob) = next.notebook_blob(path)?;
            assert_eq!(blob.id().to_string(), *oid);
            assert_eq!(blob.content(), BOOK.as_bytes());
        }
        let preview: Value =
            serde_json::to_value(next.notebook("notes/計算.IPYNB")?)
                .unwrap();
        assert_eq!(
            preview["notebook"]["cells"][0]["outputs"]["outputs"][0]
                ["value"],
            "2\n"
        );
        assert!(!preview.to_string().contains("opaque"));
        assert!(!serde_json::to_string(&first)
            .unwrap()
            .contains("metadata"));
        assert!(matches!(
            import(batch(&["added.ipynb"], None)),
            Err(Error::Conflict { .. })
        ));
        assert!(matches!(
            import(batch(
                &["added.ipynb", "projects/a.ipynb"],
                Some(&first.head)
            )),
            Err(Error::Conflict { .. })
        ));
        assert_eq!(git.fetch()?.head, Some(head));
        let second = import(batch(&["added.ipynb"], Some(&first.head)))?;
        assert!(matches!(
            import(batch(&["third.ipynb"], Some(&first.head))),
            Err(Error::Conflict { .. })
        ));
        let result = git.fetch()?;
        let commit = result.repo.find_commit(result.head.unwrap()).unwrap();
        assert_eq!(commit.id().to_string(), second.head);
        assert_eq!(commit.parent_id(0).unwrap(), head);
        assert_eq!(result.list(true)?.notebooks.unwrap().len(), 4);
        assert_eq!(
            result.notebook_blob("projects/a.ipynb")?.1.content(),
            BOOK.as_bytes()
        );
        Ok(())
    })
    .await
    .unwrap();
    server.abort();
}
