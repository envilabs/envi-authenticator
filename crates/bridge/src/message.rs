use std::io::{self, Read, Write};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

/// Requests and answers are a few hundred bytes. Anything far larger is a mistake or an attack.
const LARGEST: usize = 64 * 1024;

/// The extension wants a code for the page in front.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Where the page came from, such as `https://github.com`. The browser says this, not the page.
    pub page: String,
    /// The account the person picked, when more than one fits.
    pub account: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "answer", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Response {
    Code { digits: String, seconds_left: u64 },
    Choose { accounts: Vec<Match> },
    NoMatch,
    Locked,
    NotRunning,
    Failed,
}

/// An account that fits the page, without its code.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Match {
    pub id: String,
    pub issuer: String,
    pub name: String,
}

/// Reads one message: four bytes of length, then JSON. This is the browsers' own format, used on both sides of the
/// bridge. Returns nothing when the other side has finished.
pub fn read_message<T: DeserializeOwned>(from: &mut impl Read) -> io::Result<Option<T>> {
    let mut length = [0; 4];
    match from.read_exact(&mut length) {
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        other => other?,
    }
    let length = u32::from_ne_bytes(length) as usize;
    if length > LARGEST {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "message is too large"));
    }
    let mut body = vec![0; length];
    from.read_exact(&mut body)?;
    Ok(Some(serde_json::from_slice(&body)?))
}

pub fn write_message(to: &mut impl Write, message: &impl Serialize) -> io::Result<()> {
    let body = serde_json::to_vec(message)?;
    to.write_all(&(body.len() as u32).to_ne_bytes())?;
    to.write_all(&body)?;
    to.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_survive_the_trip() {
        let sent = Request { page: "https://github.com".into(), account: None };
        let mut wire = vec![];
        write_message(&mut wire, &sent).unwrap();
        let mut from = wire.as_slice();
        assert_eq!(read_message::<Request>(&mut from).unwrap(), Some(sent));
        assert_eq!(read_message::<Request>(&mut from).unwrap(), None);
    }

    #[test]
    fn refuses_broken_messages() {
        let huge = u32::MAX.to_ne_bytes();
        assert!(read_message::<Request>(&mut huge.as_slice()).is_err());
        let mut short = 100u32.to_ne_bytes().to_vec();
        short.extend(b"{}");
        assert!(read_message::<Request>(&mut short.as_slice()).is_err());
        let mut extra = vec![];
        write_message(&mut extra, &serde_json::json!({"page": "https://a.com", "admin": true})).unwrap();
        assert!(read_message::<Request>(&mut extra.as_slice()).is_err());
    }
}
