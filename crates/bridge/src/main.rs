//! The program the browser starts. It holds nothing and decides nothing: it passes requests to the app and answers
//! back to the extension.

use std::io;

use authenticator_bridge::{Address, Request, ask, read_message, write_message};

fn main() -> io::Result<()> {
    let address = Address::usual()?;
    let (mut input, mut output) = (io::stdin().lock(), io::stdout().lock());
    while let Some(request) = read_message::<Request>(&mut input)? {
        write_message(&mut output, &ask(&address, &request))?;
    }
    Ok(())
}
