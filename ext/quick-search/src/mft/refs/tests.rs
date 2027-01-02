use super::*;
use std::fs;

fn id(high: u64) -> Id {
    (u128::from(high) << 64).to_le_bytes()
}

#[test]
fn equal_low_halves_remain_distinct_across_snapshot_and_ipc() {
    use crate::service_ipc::{PipeRequest, PipeResponse};
    let serial = 1u64 << 48;
    let mut t = Layout {
        serial,
        ..Default::default()
    };
    let mut root = Node {
        present: true,
        ..Default::default()
    };
    for i in [2, 3] {
        root.add_child(id(i));
        t.dirs.insert(
            id(i),
            Node {
                present: true,
                bytes: i << 34,
                files: 1,
                ..Default::default()
            },
        );
    }
    t.dirs.insert(id(1), root);
    t.index().unwrap();
    let point = (serial, 99, 400);
    let data = storage::encode(&t, point).unwrap();
    for n in 0..data.len() {
        assert!(storage::decode(&data[..n], point).is_none());
    }
    for wrong in [(0, 99, 400), (serial, 98, 400), (serial, 99, 399)] {
        assert!(storage::decode(&data, wrong).is_none());
    }
    let (mut table, from) = storage::decode(&data, point).unwrap();
    assert_eq!(from, 400);
    let (total, checks) = table
        .plan(id(1), 3, &HashSet::new(), &HashSet::new())
        .unwrap();
    assert_eq!(total.bytes, 5 << 34);
    assert_eq!(checks.len(), 3);
    table
        .replace(HashMap::from([(
            id(2),
            Node {
                present: true,
                bytes: 1,
                files: 1,
                ..Default::default()
            },
        )]))
        .unwrap();
    assert_eq!(
        table
            .plan(id(1), 3, &HashSet::new(), &HashSet::new())
            .unwrap()
            .0
            .bytes,
        (3 << 34) + 1
    );
    let req = PipeRequest::RefsFolderSizeTotals {
        extended: false,
        root: "F:\\".into(),
        serial,
        ids: vec![id(2), id(3)],
    };
    let encoded = serde_json::to_vec(&req).unwrap();
    let PipeRequest::RefsFolderSizeTotals { ids, .. } = serde_json::from_slice(&encoded).unwrap()
    else {
        panic!()
    };
    assert_eq!(ids, [id(2), id(3)]);
    let reply = PipeResponse::RefsFolderSizeTotals {
        batch: super::super::Checked {
            totals: vec![total.clone()],
            ..Default::default()
        },
    };
    let encoded = serde_json::to_vec(&reply).unwrap();
    let PipeResponse::RefsFolderSizeTotals { batch } = serde_json::from_slice(&encoded).unwrap()
    else {
        panic!()
    };
    assert_eq!(batch.totals, [total]);
}

#[test]
#[ignore = "requires a writable ReFS fixture directory"]
fn real_refs_ids_and_immediate_children() {
    let root = std::env::var("VELOFILES_REFS_TEST_ROOT").unwrap();
    assert!(is_refs(&root));
    let base = std::env::current_dir()
        .unwrap()
        .join(format!("refs-direct-{}", std::process::id()));
    let sub = base.join(".git");
    fs::create_dir(&base).unwrap();
    fs::create_dir(&sub).unwrap();
    fs::write(base.join("one"), b"abc").unwrap();
    fs::write(sub.join("two"), b"123456").unwrap();
    let paths = [&base, &sub].map(|p| p.to_string_lossy().into_owned());
    let (serial, ids) = identify(&root, &paths).unwrap();
    let mut reader = Reader::new(&root, serial).unwrap();
    let (parent, child) = (ids[0].0, ids[1].0);
    let a = reader.direct(parent, &|| true, |_, _, _, _| {});
    let b = reader.direct(child, &|| true, |_, _, _, _| {});
    let path = journal::path(&reader.hint, serial, child, &root);
    // Two names under distinct parents count separately. The second
    // lookup must reread their current lengths after a write via one name.
    fs::hard_link(base.join("one"), sub.join("alias")).unwrap();
    let mut table = Layout {
        serial,
        ..Default::default()
    };
    for id in [parent, child] {
        let entry = reader.direct(id, &|| true, |_, _, _, _| {}).unwrap();
        table.dirs.insert(id, entry);
    }
    table.index().unwrap();
    let q = Query {
        root: root.clone(),
        table: std::sync::Arc::new(std::sync::RwLock::new(table)),
        dirty: Default::default(),
        pending: Default::default(),
        linked: Default::default(),
    };
    let first = q.run_refs(&[parent], serial, true, None);
    fs::write(sub.join("alias"), b"abcde").unwrap();
    let second = q.run_refs(&[parent], serial, true, None);
    fs::remove_file(sub.join("alias")).unwrap();
    fs::remove_file(base.join("one")).unwrap();
    fs::remove_file(sub.join("two")).unwrap();
    fs::remove_dir(&sub).unwrap();
    fs::remove_dir(&base).unwrap();
    assert_eq!(first.rechecked, 2);
    assert_eq!(first.totals[0].bytes, 12);
    assert_eq!(second.totals[0].bytes, 16);
    assert_eq!(second.totals[0].files, 3);
    assert_eq!(q.linked.lock().unwrap().len(), 1);
    let a = a.unwrap();
    let b = b.unwrap();
    assert_ne!(parent, child);
    assert_eq!(path, Some(paths[1].clone()));
    assert_eq!(a.children(), &[child]);
    assert!(!a.incomplete && !b.incomplete);
    assert_eq!((a.bytes, b.bytes), (3, 6));
    assert!(open_dir(&reader.hint, serial, child).is_none());
}
