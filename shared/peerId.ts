/**
 * Peer ID format shared by the signaling server and the browser client.
 *
 * IDs look like `falcon-7k3m9q`: a word for readability plus 6 characters drawn from
 * an alphabet without look-alike glyphs (no 0/o, 1/l/i). The server assigns IDs;
 * clients never choose their own.
 */

/** Alphabet for the random suffix: lowercase, no 0, 1, i, l, o. 31 symbols. */
export const PEER_ID_SUFFIX_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const PEER_ID_SUFFIX_LENGTH = 6;

export const PEER_ID_PATTERN = /^[a-z]{2,24}-[23456789abcdefghjkmnpqrstuvwxyz]{6}$/;

export type PeerId = string & { readonly __brand?: 'PeerId' };

export function isValidPeerId(value: unknown): value is PeerId {
  return typeof value === 'string' && PEER_ID_PATTERN.test(value);
}

/**
 * Normalizes user input (pasted IDs, invite links, stray whitespace, uppercase)
 * into canonical form. Returns null if the result is not a valid ID.
 */
export function normalizePeerId(input: string): PeerId | null {
  let value = input.trim();
  // Accept a pasted invite link such as https://host/?connect=falcon-7k3m9q
  const fromLink = /[?&#]connect=([^&#\s]+)/i.exec(value);
  if (fromLink) value = decodeURIComponent(fromLink[1]);
  value = value.toLowerCase().replace(/\s+/g, '');
  return isValidPeerId(value) ? value : null;
}

/**
 * Word list carried over from the original Sprintora ID generator (App.jsx),
 * lowercased and de-duplicated.
 */
export const PEER_ID_WORDS: readonly string[] = Array.from(
  new Set(
    [
      'Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel',
      'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa',
      'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey',
      'Xray', 'Yankee', 'Zulu', 'Blaze', 'Storm', 'Bolt', 'Spark', 'Falcon',
      'Horizon', 'Zephyr', 'Breeze', 'Shadow', 'Maverick', 'Nimbus', 'Vortex',
      'Flare', 'Quartz', 'Cosmos', 'Orbit', 'Glint', 'Talon', 'Frost', 'Lunar',
      'Sonic', 'Quasar', 'Spectra', 'Phoenix', 'Raven', 'Glacier', 'Onyx', 'Cobalt',
      'Nebula', 'Solstice', 'Inferno', 'Stellar', 'Titan', 'Ember', 'Tempest',
      'Galaxy', 'Sable', 'Archer', 'Blizzard', 'Aurora', 'Sphinx', 'Griffin',
      'Jaguar', 'Pinnacle', 'Summit', 'Cascade', 'Velocity', 'Rogue', 'Seraph',
      'Nova', 'Hyperion', 'Magnet', 'Ivory', 'Comet', 'Blip', 'Osprey', 'Drift',
      'Forge', 'Thorn', 'Hawk', 'Scorch', 'Sage', 'Flint', 'Quill', 'Crest',
      'Dawn', 'Venom', 'Wisp', 'Aether', 'Specter', 'Rune', 'Vega', 'Bison',
      'Drake', 'Cypher', 'Apex', 'Beacon', 'Fusion', 'Everest', 'Striker',
      'Scorpion', 'Radiant', 'Saber', 'Volt', 'Tornado', 'Thunder', 'Fury',
      'Zenith', 'Titanium', 'Optimus', 'Voyager', 'Aspen', 'Mistral', 'Orion',
      'Chimera', 'Hurricane', 'Oracle', 'Aegis', 'Paladin', 'Mirage', 'Voyage',
      'Omega', 'Artemis', 'Drifter', 'Ion', 'Noble', 'Vanguard', 'Goliath',
      'Sentinel', 'Blitz', 'Atlas', 'Sapphire', 'Orchid', 'Pyro', 'Cyclone',
      'Thunderbolt', 'Blade', 'Cinder', 'Boulder', 'Stingray', 'Typhoon',
      'Axel', 'Laser', 'Fission', 'Thrasher', 'Pulse', 'Juno', 'Exodus',
      'Nomad', 'Tundra', 'Starfire', 'Ignite', 'Solaris', 'Banshee', 'Hypernova',
      'Renegade', 'Marauder',
      'Colossus', 'Dusk', 'Nightfall', 'Quantum',
      'Whirlwind', 'Axon', 'Equinox', 'Catalyst', 'Helix', 'Eclipse', 'Serenade',
      'Valiant', 'Zeus', 'Viper', 'Flame', 'Firestorm', 'Odyssey', 'Valkyrie',
      'Ignis', 'Eagle', 'Triton', 'Hydra', 'Peregrine', 'Starlight', 'Magnetar',
      'Paragon', 'Helios', 'Ignition', 'Genesis', 'Radial', 'Vertex', 'Eon',
      'Spire', 'Lumen', 'Crimson', 'Frostbite', 'Synergy', 'Infinity', 'Axiom',
      'Flash', 'Starfall', 'Solace', 'Guardian', 'Zealot', 'Spectral', 'Strider',
      'Turbine', 'Galaxia',
      'Aarav', 'Vivaan', 'Aditya', 'Krishna', 'Aryan', 'Kavya', 'Dhruv', 'Ishaan',
      'Neeraj', 'Vihan', 'Ananya', 'Saanvi', 'Kiran', 'Tara', 'Lakshya', 'Rishi',
      'Nishant', 'Parth', 'Arjun', 'Shiv', 'Keshav', 'Rohit', 'Tanishq', 'Tejas',
      'Yash', 'Vivek', 'Chaitanya', 'Aditi', 'Sneha', 'Amrita', 'Riya', 'Aisha',
      'Raghav', 'Shreya', 'Varun', 'Manish', 'Gaurav', 'Maya', 'Anjali', 'Ritika',
      'Swara', 'Pooja', 'Rahul', 'Siddharth', 'Nisha', 'Pranav', 'Bhumi', 'Dev',
      'Aniket', 'Arnav', 'Anushka', 'Harsh', 'Akhil', 'Kunal', 'Suhana', 'Ritu',
      'Niharika', 'Kanika', 'Sanya', 'Navya', 'Meera', 'Reyansh', 'Vidya', 'Raj',
      'Samar', 'Ayaan', 'Sarthak', 'Ira', 'Samarth', 'Gagan', 'Devansh', 'Vikas',
      'Piyush', 'Aman', 'Yuvraj', 'Rana', 'Priya', 'Shruti', 'Simran', 'Mohan',
      'Vani', 'Ruchi', 'Sagar', 'Kabir', 'Harsha', 'Sejal', 'Veer', 'Tanvi',
      'Ravindra', 'Madhav', 'Vikram', 'Bhavya', 'Jai', 'Alok', 'Rakesh', 'Kartik',
      'Mitali', 'Amar', 'Sahil', 'Nitin', 'Vaibhav', 'Sonia', 'Rupesh', 'Kriti',
      'Harshit', 'Sukriti', 'Srishti', 'Yamini', 'Jayant', 'Prerna', 'Siddhi',
      'Ajay', 'Ramesh', 'Mehul', 'Shantanu', 'Ekta', 'Hemant', 'Rajesh',
      'Rohini', 'Sumit', 'Tanuja', 'Sudeep', 'Anmol', 'Vishal', 'Neha', 'Shivani',
      'Arun', 'Aakaash', 'Karthik', 'Vishnu', 'Sanjay', 'Hari', 'Gokul', 'Shiva', 'Ravi',
      'Praveen', 'Senthil', 'Kavin', 'Saravanan', 'Ashok', 'Dinesh', 'Ganesh',
      'Sathya', 'Kumar', 'Tharun', 'Suresh', 'Balaji', 'Mani',
      'Vijay', 'Raghavan', 'Kamal', 'Naveen', 'Bharath', 'Prakash', 'Vignesh',
      'Madhan', 'Sriram', 'Anand', 'Vimal', 'Deepak', 'Aravind', 'Surya',
      'Lakshmi', 'Divya', 'Sangeetha', 'Gayathri', 'Anitha', 'Kavitha',
      'Janani', 'Meena', 'Nithya', 'Rani', 'Latha', 'Rekha',
      'Malar', 'Sandhya', 'Anu', 'Bhuvana', 'Sindhu', 'Shalini', 'Preethi', 'Munnsamy',
      'Devi', 'Uma', 'Kala', 'Radha', 'Swathi', 'Savitha', 'Aarthi', 'Asha',
      'Sowmya', 'Padma', 'Rupa', 'Suganya', 'Geetha', 'Renuka', 'Roja',
    ].map((w) => w.toLowerCase()),
  ),
);
