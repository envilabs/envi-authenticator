//! Reads setup QR codes from the screen or from an image. Pictures stay in memory and are dropped after reading.

use std::io::Cursor;

use authenticator_core::setup_links;
use image::{DynamicImage, GrayImage, ImageReader, Limits};

/// Far larger than any screen, and small enough that a hostile file can't fill the memory.
const LARGEST_SIDE: u32 = 16_000;

pub fn read_image(bytes: &[u8]) -> Result<Vec<String>, String> {
    let mut reader =
        ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| "That file isn't an image.")?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(LARGEST_SIDE);
    limits.max_image_height = Some(LARGEST_SIDE);
    reader.limits(limits);
    let picture = reader.decode().map_err(|_| "That file isn't an image we can read.")?;
    found(read(&picture), "There's no setup QR code in that image.")
}

/// Looks at every screen. The system may ask for permission the first time.
pub fn read_screens() -> Result<Vec<String>, String> {
    let refused = "Your system didn't let the app look at the screen. Allow it in system settings, or paste a picture of the QR code.";
    let monitors = xcap::Monitor::all().map_err(|_| refused)?;
    let pictures: Vec<_> = monitors.iter().filter_map(|m| m.capture_image().ok()).collect();
    if pictures.is_empty() {
        return Err(refused.into());
    }
    let links = pictures
        .into_iter()
        .filter_map(|p| image::RgbaImage::from_raw(p.width(), p.height(), p.into_raw()))
        .flat_map(|p| read(&DynamicImage::ImageRgba8(p)))
        .collect();
    // Without permission, a Mac hands over a picture of the wallpaper instead of refusing.
    let nothing = if cfg!(target_os = "macos") {
        "No setup QR code on the screen. If you can see one, allow Envi Authenticator under Screen Recording in System Settings, then reopen the app."
    } else {
        "No setup QR code on the screen. Make sure all of it is visible, then try again."
    };
    found(links, nothing)
}

fn found(mut links: Vec<String>, nothing: &str) -> Result<Vec<String>, String> {
    links.sort();
    links.dedup();
    if links.is_empty() { Err(nothing.into()) } else { Ok(links) }
}

/// Every setup link in a picture. Other QR codes are ignored.
fn read(picture: &DynamicImage) -> Vec<String> {
    let mut gray = picture.to_luma8();
    let links = codes(&gray);
    if !links.is_empty() {
        return links;
    }
    // Dark pages often draw light codes on a dark background, which readers miss.
    image::imageops::invert(&mut gray);
    codes(&gray)
}

fn codes(picture: &GrayImage) -> Vec<String> {
    let (width, height) = (picture.width() as usize, picture.height() as usize);
    let mut ready =
        rqrr::PreparedImage::prepare_from_greyscale(width, height, |x, y| picture.get_pixel(x as u32, y as u32).0[0]);
    ready
        .detect_grids()
        .iter()
        .filter_map(|grid| grid.decode().ok())
        .map(|(_, text)| text)
        .filter(|text| !setup_links(text).is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Luma};

    const LINK: &str = "otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP&issuer=GitHub";

    fn picture(text: &str, ink: u8, paper: u8) -> Vec<u8> {
        let code = qrcode::QrCode::new(text).unwrap();
        let size = code.width() as u32;
        let dark = code.to_colors();
        // A large page with the code away from the corner, as on a real screen.
        let page = GrayImage::from_fn(1400, 900, |x, y| {
            let inside = (x >= 500 && y >= 200).then(|| ((x - 500) / 6, (y - 200) / 6));
            match inside {
                Some((i, j)) if i < size && j < size && dark[(j * size + i) as usize] == qrcode::Color::Dark => {
                    Luma([ink])
                }
                _ => Luma([paper]),
            }
        });
        let mut png = Cursor::new(vec![]);
        page.write_to(&mut png, ImageFormat::Png).unwrap();
        png.into_inner()
    }

    #[test]
    fn finds_a_code_on_light_and_dark_pages() {
        assert_eq!(read_image(&picture(LINK, 0, 255)).unwrap(), [LINK]);
        assert_eq!(read_image(&picture(LINK, 240, 13)).unwrap(), [LINK]);
        let google = "otpauth-migration://offline?data=CgA%3D";
        assert_eq!(read_image(&picture(google, 0, 255)).unwrap(), [google]);
    }

    #[test]
    fn ignores_everything_else() {
        assert!(read_image(&picture("https://example.com", 0, 255)).is_err());
        assert!(read_image(b"not a picture").is_err());
        assert!(read_image(b"").is_err());
    }
}
