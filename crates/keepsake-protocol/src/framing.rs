#[must_use]
pub fn framed(label: &str, fields: &[&[u8]]) -> Vec<u8> {
    let length = fields
        .iter()
        .fold(label.len() + 8, |total, field| total + field.len() + 8);
    let mut message = Vec::with_capacity(length);
    push(&mut message, label.as_bytes());
    for field in fields {
        push(&mut message, field);
    }
    message
}

fn push(message: &mut Vec<u8>, field: &[u8]) {
    let length = u64::try_from(field.len()).expect("a slice length always fits in 64 bits");
    message.extend_from_slice(&length.to_be_bytes());
    message.extend_from_slice(field);
}
