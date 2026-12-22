import { useEffect, useState } from "react";
import axios from "./apiClient.js";

const API_URL = import.meta.env.VITE_API_URL || "/api";

export const TERMS = ["First Term", "Second Term", "Third Term"];

/**
 * The current academic year and term, worked out by the server from the
 * term dates the administrator saved:
 * { academicYear, term, isTermOpen, periodLabel, source, ... }.
 */
export const getCurrentAcademicPeriod = async () => {
  const accessToken = localStorage.getItem("accessToken");
  if (!accessToken) {
    throw new Error("Please sign in again to load the school calendar.");
  }
  try {
    const response = await axios.get(`${API_URL}/academic-calendar/current`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.data;
  } catch (error) {
    throw new Error(
      error.response?.data?.message ||
        error.message ||
        "Unable to load the current term.",
      { cause: error },
    );
  }
};

/**
 * React hook for the current academic period. `period` is null while it
 * loads or if it could not be loaded.
 */
export const useCurrentAcademicPeriod = (refreshKey = 0) => {
  const [state, setState] = useState({ period: null, error: "", isLoading: true });

  useEffect(() => {
    let active = true;
    getCurrentAcademicPeriod()
      .then((period) => {
        if (active) setState({ period, error: "", isLoading: false });
      })
      .catch((error) => {
        if (active) {
          setState({ period: null, error: error.message, isLoading: false });
        }
      });
    return () => {
      active = false;
    };
  }, [refreshKey]);

  return state;
};
