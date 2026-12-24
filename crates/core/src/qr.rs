use crate::import::setup_links;

/// Every setup link in a grey picture, one byte for each point. Other QR codes are ignored.
pub fn read_qr(width: usize, height: usize, mut picture: Vec<u8>) -> Vec<String> {
    if width == 0 || width.checked_mul(height) != Some(picture.len()) {
        return vec![];
    }
    let mut links = codes(width, height, &picture);
    if links.is_empty() {
        // Dark pages often draw light codes on a dark background, which readers miss.
        picture.iter_mut().for_each(|point| *point = 255 - *point);
        links = codes(width, height, &picture);
    }
    links.sort();
    links.dedup();
    links
}

fn codes(width: usize, height: usize, picture: &[u8]) -> Vec<String> {
    let mut ready = rqrr::PreparedImage::prepare_from_greyscale(width, height, |x, y| picture[y * width + x]);
    ready
        .detect_grids()
        .iter()
        .filter_map(|grid| grid.decode().ok())
        .map(|(_, text)| text)
        .filter(|text| !setup_links(text).is_empty())
        .collect()
}
