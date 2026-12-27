// Vite hoists eager glob imports. Install the bridge and load styles in
// production order here, before the fixture module containing the glob.
import './bridge';
import '../../src/App';
import '../../src/glass.css';
import './index';
