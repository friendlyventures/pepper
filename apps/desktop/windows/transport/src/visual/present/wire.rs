//! Length-prefixed metadata and one bounded Annex B unit, broker to worker only.
use super::super::annex_b::MAX_UNIT;
use super::{Bounds, Check};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Track {
    pub generation: u64,
    pub epoch: u64,
    pub screen: bool,
}

#[derive(Debug, Copy, Clone, PartialEq, Serialize, Deserialize)]
pub struct View {
    pub rect: Bounds,
    pub local: Option<Track>,
    pub remote: Option<Track>,
    pub inset: Option<Track>,
}

impl View {
    pub(super) fn remotes(self) -> [Option<Track>; 2] {
        [
            self.remote.filter(|t| !t.screen).or(self.inset),
            self.remote.filter(|t| t.screen),
        ]
    }
}

#[derive(Debug, Copy, Clone, Serialize, Deserialize)]
pub enum Header {
    Reset,
    Scene {
        view: Option<View>,
        until: u64,
        ack: bool,
    },
    Picture {
        local: bool,
        track: Track,
        width: u16,
        height: u16,
        idr: bool,
        timestamp: u64,
        len: usize,
    },
}
impl Header {
    fn payload(self) -> Check<usize> {
        match self {
            Self::Picture { len, .. } if len == 0 || len > MAX_UNIT => {
                Err("Invalid access unit size".into())
            }
            Self::Picture { len, .. } => Ok(len),
            _ => Ok(0),
        }
    }

    pub fn send(self, out: &mut impl Write, bytes: &[u8]) -> Check<()> {
        let info = serde_json::to_vec(&self)?;
        if info.len() > 1024 || bytes.len() != self.payload()? {
            return Err("Invalid video packet".into());
        }
        out.write_all(&(info.len() as u16).to_le_bytes())?;
        out.write_all(&info)?;
        out.write_all(bytes)?;
        Ok(())
    }

    pub fn read(input: &mut impl Read) -> Check<(Self, Vec<u8>)> {
        let mut prefix = [0; 2];
        input.read_exact(&mut prefix)?;
        let n = u16::from_le_bytes(prefix) as usize;
        let mut info = [0; 1024];
        let slice = info.get_mut(..n).ok_or("Invalid header length")?;
        input.read_exact(slice)?;
        let header: Self = serde_json::from_slice(slice)?;
        let mut bytes = vec![0; header.payload()?];
        input.read_exact(&mut bytes)?;
        Ok((header, bytes))
    }
}
