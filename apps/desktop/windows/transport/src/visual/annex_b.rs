//! Wire contract shared with Apple VideoAnnexB. Validate SPS geometry before
//! passing a remote access unit to a transform that may allocate frame pools.
pub const MAX_UNIT: usize = 512 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

impl Size {
    pub fn valid(self) -> bool {
        let (w, h) = (self.width, self.height);
        (16..=1080).contains(&w.min(h)) && w.max(h) <= 1920 && (w | h) & 1 == 0
    }
}

// Only the prefix through frame cropping is needed. Limit the parser's work
// even if a remote SPS has no terminating Exp-Golomb bit.
struct Bits {
    data: [u8; 128],
    pos: usize,
    len: usize,
}

impl Bits {
    fn new(rbsp: &[u8]) -> Self {
        let mut bits = Self {
            data: [0; 128],
            pos: 0,
            len: 0,
        };
        let mut zeros = 0;
        for &b in rbsp {
            if zeros == 2 && b == 3 {
                zeros = 0;
                continue;
            }
            bits.data[bits.len] = b;
            bits.len += 1;
            if bits.len == bits.data.len() {
                break;
            }
            zeros = if b == 0 { zeros + 1 } else { 0 };
        }
        bits
    }

    fn bit(&mut self) -> Option<u32> {
        if self.pos / 8 >= self.len {
            return None;
        }
        let value = self.data[self.pos / 8] >> (7 - self.pos % 8);
        self.pos += 1;
        Some((value & 1).into())
    }

    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 24 {
                return None;
            }
        }
        let mut v = 1;
        for _ in 0..zeros {
            v = v * 2 + self.bit()?;
        }
        Some(v - 1)
    }
}

fn dimensions(sps: &[u8]) -> Option<Size> {
    // Constrained Baseline, 4:2:0, progressive only.
    if *sps.get(1)? != 66 || sps.get(2)? & 0x40 == 0 {
        return None;
    }
    let mut bits = Bits::new(sps.get(4..)?);
    if bits.ue()? > 31 || bits.ue()? > 12 {
        return None;
    }
    match bits.ue()? {
        0 => {
            bits.ue()?;
        }
        1 => {
            bits.bit()?;
            bits.ue()?;
            bits.ue()?;
            let count = bits.ue()?;
            if count > 255 {
                return None;
            }
            for _ in 0..count {
                bits.ue()?;
            }
        }
        2 => {}
        _ => return None,
    }
    if bits.ue()? > 16 {
        return None;
    }
    bits.bit()?;
    let width = (bits.ue()? + 1) * 16;
    let height = (bits.ue()? + 1) * 16;
    if width.max(height) > 1920 || width.min(height) > 1088 || bits.bit()? != 1 {
        return None;
    }
    bits.bit()?;
    let mut size = Size { width, height };
    if bits.bit()? != 0 {
        // Pepper pictures always start at the top left.
        if bits.ue()? != 0 {
            return None;
        }
        size.width = width.checked_sub(2 * bits.ue()?)?;
        if bits.ue()? != 0 {
            return None;
        }
        size.height = height.checked_sub(2 * bits.ue()?)?;
    }
    (size.valid()
        && size.width.next_multiple_of(16) == width
        && size.height.next_multiple_of(16) == height)
        .then_some(size)
}

#[derive(Default)]
struct Units {
    count: usize,
    sps: Option<Size>,
    pps: bool,
    idr: Option<bool>,
}

impl Units {
    fn push(&mut self, unit: &[u8]) -> Option<()> {
        self.count += 1;
        if self.count > 256 || unit.len() < 2 || unit[0] & 0x80 != 0 {
            return None;
        }
        match unit[0] & 31 {
            7 if self.idr.is_none() && self.sps.is_none() => self.sps = Some(dimensions(unit)?),
            8 if self.idr.is_none() && !self.pps => self.pps = true,
            1 | 5 => {
                let idr = unit[0] & 31 == 5;
                if self.idr.replace(idr).is_some_and(|prior| prior != idr) {
                    return None;
                }
            }
            6 | 9 | 12 => {}
            _ => return None,
        }
        Some(())
    }

    fn parse(packet: &[u8]) -> Option<Self> {
        if packet.len() > MAX_UNIT {
            return None;
        }
        let mut units = Self::default();
        let (mut start, mut zeros) = (0, 0);
        for (i, b) in packet.iter().copied().enumerate() {
            if b == 0 {
                zeros += 1;
                continue;
            }
            if b == 1 && zeros >= 2 {
                if start != 0 {
                    units.push(&packet[start..i - zeros])?;
                } else if zeros != i {
                    return None;
                }
                start = i + 1;
            }
            zeros = 0;
        }
        if start == 0 {
            return None;
        }
        units.push(&packet[start..packet.len() - zeros])?;
        Some(units)
    }
}

pub fn validate(packet: &[u8], size: Size, keyframe: bool) -> bool {
    Units::parse(packet).is_some_and(|u| {
        u.idr == Some(keyframe)
            && u.pps == keyframe
            && u.sps == keyframe.then_some(size)
            && size.valid()
    })
}

// Some encoders advertise SPS/PPS out of band. Pepper needs them in every IDR.
pub fn encoded(mut bytes: Vec<u8>, size: Size, header: &[u8]) -> Option<(Vec<u8>, bool)> {
    let units = Units::parse(&bytes)?;
    let key = units.idr?;
    if key && units.sps.is_none() && !units.pps {
        if header.is_empty() || header.len() > MAX_UNIT - bytes.len() {
            return None;
        }
        bytes.splice(..0, header.iter().copied());
        return validate(&bytes, size, true).then_some((bytes, true));
    }
    (units.pps == key && units.sps == key.then_some(size) && size.valid()).then_some((bytes, key))
}

// Synthetic red 160x90 from libx264 Baseline (no SEI). Six padded luma lines.
#[cfg(any(test, all(feature = "visual-proof", debug_assertions)))]
pub const RED: &[u8] = &[
    0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xc0, 0x0b, 0xd9, 0x02, 0x8d, 0xf9, 0x30, 0x11, 0x00, 0x00,
    0x03, 0x00, 0x01, 0x00, 0x00, 0x03, 0x00, 0x3c, 0x8f, 0x14, 0x2a, 0x48, 0x00, 0x00, 0x00, 0x01,
    0x68, 0xcb, 0x83, 0xcb, 0x20, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x04, 0xbc, 0x46, 0x28, 0x00,
    0x0a, 0x8b, 0xc7, 0x00, 0x01, 0x28, 0xd8, 0xe0, 0x00, 0x2f, 0xad, 0x27, 0x27, 0x27, 0x27, 0x27,
    0x27, 0x27, 0x27, 0x27, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7,
    0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d,
    0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x75, 0xd7, 0x5d, 0x78,
];

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cropped_sps_must_agree_with_declared_geometry_and_picture_kind() {
        let (header, idr) = RED.split_at(37);
        let size = Size {
            width: 160,
            height: 90,
        };
        let (packet, key) = encoded(idr.to_vec(), size, header).unwrap();
        assert_eq!(packet, RED);
        assert!(key && validate(&packet, size, true));
        assert!(!validate(&packet, Size { height: 96, ..size }, true));
        assert!(!validate(&packet, size, false));
        assert!(!validate(idr, size, true));
        assert!(!validate(
            &[packet.as_slice(), &[0, 0, 1, 0x41, 0x80]].concat(),
            size,
            true
        ));
        assert!(!validate(&vec![0; MAX_UNIT + 1], size, false));
        for i in 0..=header.len() {
            assert!(!validate(&packet[..i], size, true));
        }
    }
}
