import Navbar from "../components/Navbar";
import Header from "../components/Header";
import SchoolNoticeBoard from "../components/SchoolNoticeBoard";
import Statictics from "../components/Statictics";
import Mainboday from "../components/Mainboday";
import LatestNews from "../components/LatestNews";
import LandingAdminProfile from "../components/LandingAdminProfile";
import Footer from "../components/Footer";
import useScrollReveal from "../hooks/useScrollReveal";

const LandingPage = ({ theme, toggleTheme }) => {
  const revealRoot = useScrollReveal();

  return (
    <div
      ref={revealRoot}
      className={
        theme === "dark"
          ? "min-h-screen bg-[radial-gradient(circle_at_top,_rgba(59,130,246,0.18),_transparent_40%),linear-gradient(to_bottom,_#111827,_#0f172a)] text-slate-100"
          : "min-h-screen bg-[radial-gradient(circle_at_top,_rgba(37,99,235,0.07),_transparent_45%),linear-gradient(to_bottom,_#f8fbff,_#ffffff)] text-slate-800"
      }
    >
      <Navbar theme={theme} toggleTheme={toggleTheme} />
      <Header />
      <SchoolNoticeBoard />
      <Statictics />
      <Mainboday />
      <LatestNews />
      <LandingAdminProfile />
      <Footer />
    </div>
  );
};

export default LandingPage;
