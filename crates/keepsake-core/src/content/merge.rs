use super::model::{Content, Entry, EntryData, Group, newest_past_entries};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Winner {
    Local,
    Remote,
}

struct Merging {
    winner: Winner,
    has_conflict: bool,
}

impl Merging {
    fn newest(local_ms: u64, remote_ms: u64) -> Self {
        let winner = if local_ms > remote_ms {
            Winner::Local
        } else {
            Winner::Remote
        };
        Self {
            winner,
            has_conflict: false,
        }
    }

    fn pick<Field: PartialEq + Clone>(
        &mut self,
        base: Option<&Field>,
        local: &Field,
        remote: &Field,
    ) -> Field {
        if local == remote || base == Some(local) {
            return remote.clone();
        }
        if base == Some(remote) {
            return local.clone();
        }
        self.has_conflict = true;
        match self.winner {
            Winner::Local => local.clone(),
            Winner::Remote => remote.clone(),
        }
    }
}

#[must_use]
pub fn merge(base: Option<&Content>, local: &Content, remote: &Content) -> Content {
    if local == remote || base == Some(local) {
        return remote.clone();
    }
    if base == Some(remote) {
        return local.clone();
    }
    match (local, remote) {
        (Content::Entry(local), Content::Entry(remote)) => {
            let base = match base {
                Some(Content::Entry(entry)) => Some(entry.as_ref()),
                Some(Content::Group(_) | Content::Deleted { .. }) | None => None,
            };
            Content::Entry(Box::new(merge_entries(base, local, remote)))
        }
        (Content::Group(local), Content::Group(remote)) => {
            let base = match base {
                Some(Content::Group(group)) => Some(group),
                Some(Content::Entry(_) | Content::Deleted { .. }) | None => None,
            };
            Content::Group(merge_groups(base, local, remote))
        }
        (Content::Entry(_) | Content::Group(_), Content::Deleted { .. }) => local.clone(),
        (Content::Deleted { .. }, Content::Entry(_) | Content::Group(_))
        | (Content::Deleted { .. }, Content::Deleted { .. })
        | (Content::Entry(_), Content::Group(_))
        | (Content::Group(_), Content::Entry(_)) => remote.clone(),
    }
}

fn merge_entries(base: Option<&Entry>, local: &Entry, remote: &Entry) -> Entry {
    let mut merging = Merging::newest(local.modified_at_ms, remote.modified_at_ms);
    let old = base.map(|entry| &entry.data);
    let data = EntryData {
        title: merging.pick(
            old.map(|data| &data.title),
            &local.data.title,
            &remote.data.title,
        ),
        username: merging.pick(
            old.map(|data| &data.username),
            &local.data.username,
            &remote.data.username,
        ),
        password: merging.pick(
            old.map(|data| &data.password),
            &local.data.password,
            &remote.data.password,
        ),
        urls: merging.pick(
            old.map(|data| &data.urls),
            &local.data.urls,
            &remote.data.urls,
        ),
        notes: merging.pick(
            old.map(|data| &data.notes),
            &local.data.notes,
            &remote.data.notes,
        ),
        otp: merging.pick(old.map(|data| &data.otp), &local.data.otp, &remote.data.otp),
        tags: merging.pick(
            old.map(|data| &data.tags),
            &local.data.tags,
            &remote.data.tags,
        ),
        custom: merging.pick(
            old.map(|data| &data.custom),
            &local.data.custom,
            &remote.data.custom,
        ),
        attachments: merging.pick(
            old.map(|data| &data.attachments),
            &local.data.attachments,
            &remote.data.attachments,
        ),
        passkeys: merging.pick(
            old.map(|data| &data.passkeys),
            &local.data.passkeys,
            &remote.data.passkeys,
        ),
    };
    let mut history = [local.history.as_slice(), remote.history.as_slice()].concat();
    if merging.has_conflict {
        history.push(match merging.winner {
            Winner::Local => remote.as_past(),
            Winner::Remote => local.as_past(),
        });
    }
    Entry {
        data,
        group: merging.pick(base.map(|entry| &entry.group), &local.group, &remote.group),
        created_at_ms: local.created_at_ms.min(remote.created_at_ms),
        modified_at_ms: local.modified_at_ms.max(remote.modified_at_ms),
        history: newest_past_entries(history),
    }
}

fn merge_groups(base: Option<&Group>, local: &Group, remote: &Group) -> Group {
    let mut merging = Merging::newest(local.modified_at_ms, remote.modified_at_ms);
    Group {
        name: merging.pick(base.map(|group| &group.name), &local.name, &remote.name),
        parent: merging.pick(
            base.map(|group| &group.parent),
            &local.parent,
            &remote.parent,
        ),
        modified_at_ms: local.modified_at_ms.max(remote.modified_at_ms),
    }
}
